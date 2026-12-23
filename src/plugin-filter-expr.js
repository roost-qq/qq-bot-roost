/**
 * 插件过滤器表达式 · 纯逻辑模块（U55 批 1，零接入）
 * ================================================
 * 受限布尔表达式：字段读取 / 比较 / && || ! / 字面量数组与字符串方法。
 * 零 runtime import、零 IO、无动态代码求值、无动态正则构造。
 *
 * 入口：
 *   validatePluginFilterExpression(raw) -> { ok, expression? , error?, message?, pos? }
 *   compilePluginFilter(expression)     -> PluginFilterAst（内部 LRU ≤ 200，按归一化表达式字符串缓存）
 *   evalPluginFilter(exprOrAst, snap)   -> boolean（全函数，异常一律 false）
 *   matchesPluginFilter(config, snap)   -> boolean（空配置/空表达式恒 true）
 *   normalizePluginFilters(raw)         -> { filters, errors }
 *   describePluginFilter(exprOrAst)     -> { ok, description? , error?, message?, pos? }
 */
const MAX_EXPRESSION_LENGTH = 2000;
const MAX_AST_NODES = 256;
const MAX_ARRAY_ITEMS = 32;
const MAX_STRING_LENGTH = 200;
const MAX_DEPTH = 32;
const MAX_TOKENS = 512;
const MAX_CACHE_ENTRIES = 200;
const MAX_PROMPT_LENGTH = 500;
const NO_PERMISSION_LEVEL = 9999;
const FIELDS = [
    'kind',
    'isDirect',
    'chatId',
    'groupId',
    'guildId',
    'channelId',
    'userId',
    'botId',
    'isCommand',
    'command',
    'level',
    'isOwner',
    'mentioned',
];
const METHODS = ['includes', 'startsWith', 'endsWith'];
const COMPARE_OPS = ['===', '!==', '==', '!=', '>=', '<=', '>', '<'];
function filterError(code, message, pos) {
    const err = new Error(message);
    err.code = code;
    err.pos = Number.isFinite(pos) && pos >= 0 ? pos : 0;
    err.pluginFilterError = true;
    return err;
}
function asFilterError(err) {
    if (err && typeof err === 'object' && err.pluginFilterError) {
        return err;
    }
    const message = err && typeof err.message === 'string' ? err.message : '表达式无效';
    return filterError('syntax_error', message, 0);
}
function errorResult(err) {
    const e = asFilterError(err);
    return { ok: false, error: e.code, message: e.message, pos: e.pos };
}
function hasOwnValue(obj, key) {
    return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}
/** 查找与 `(` 匹配的 `)`，跳过字符串字面量与转义。返回 -1 表示未闭合。 */
function findMatchingParen(s, openPos) {
    let depth = 0;
    let quote = '';
    let escaped = false;
    for (let i = openPos; i < s.length; i++) {
        const c = s[i];
        if (quote) {
            if (escaped) {
                escaped = false;
            }
            else if (c === '\\') {
                escaped = true;
            }
            else if (c === quote) {
                quote = '';
            }
            continue;
        }
        if (c === "'" || c === '"') {
            quote = c;
            continue;
        }
        if (c === '(')
            depth++;
        else if (c === ')') {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/**
 * 剥离允许的包装：代码围栏、可选 `if (...)` / `if (...) { ... }`、可选 `return`、末尾分号。
 * 剥完仍由解析器严格消费剩余字符，任何多余字符都会报 syntax_error。
 */
function stripWrappers(input) {
    let s = input.trim();
    let guard = 0;
    while (guard++ < 12) {
        if (s.startsWith('```')) {
            if (!s.endsWith('```') || s.length < 6) {
                throw filterError('syntax_error', '代码围栏未闭合', 0);
            }
            const firstNewline = s.indexOf('\n');
            let inner;
            if (firstNewline === -1) {
                inner = s.slice(3, -3);
            }
            else {
                const header = s.slice(3, firstNewline).trim();
                if (!/^[A-Za-z0-9_-]*$/.test(header)) {
                    throw filterError('syntax_error', '代码围栏语言标记不合法', 3);
                }
                inner = s.slice(firstNewline + 1, -3);
            }
            s = inner.trim();
            continue;
        }
        if (s.endsWith(';')) {
            s = s.slice(0, -1).trimEnd();
            continue;
        }
        if (/^return(?![A-Za-z0-9_$])/.test(s)) {
            s = s.slice(6).trimStart();
            continue;
        }
        if (/^if(?![A-Za-z0-9_$])/.test(s)) {
            const afterIf = s.slice(2).trimStart();
            if (!afterIf.startsWith('(')) {
                throw filterError('syntax_error', 'if 包装缺少左括号', 2);
            }
            const openPos = s.length - afterIf.length;
            const closePos = findMatchingParen(s, openPos);
            if (closePos < 0) {
                throw filterError('syntax_error', 'if 包装括号未闭合', openPos);
            }
            const rest = s.slice(closePos + 1).trim();
            let inner;
            if (rest === '') {
                inner = s.slice(openPos + 1, closePos);
            }
            else if (rest.startsWith('{') && rest.endsWith('}')) {
                inner = rest.slice(1, -1);
            }
            else {
                throw filterError('syntax_error', 'if 包装后存在多余字符', closePos + 1);
            }
            s = inner.trim();
            continue;
        }
        break;
    }
    return s.trim();
}
function tokenize(source) {
    const tokens = [];
    let i = 0;
    const len = source.length;
    const pushToken = (tok) => {
        tokens.push(tok);
        if (tokens.length > MAX_TOKENS) {
            throw filterError('expression_too_complex', `token 数超过 ${MAX_TOKENS}`, tok.pos);
        }
    };
    while (i < len) {
        const ch = source[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        const start = i;
        if (ch === "'" || ch === '"') {
            const quote = ch;
            i++;
            let value = '';
            let closed = false;
            while (i < len) {
                const c = source[i];
                if (c === quote) {
                    i++;
                    closed = true;
                    break;
                }
                if (c === '\\') {
                    i++;
                    if (i >= len) {
                        throw filterError('syntax_error', '字符串转义未完成', start);
                    }
                    const esc = source[i];
                    if (esc === 'n')
                        value += '\n';
                    else if (esc === 'r')
                        value += '\r';
                    else if (esc === 't')
                        value += '\t';
                    else if (esc === '\\')
                        value += '\\';
                    else if (esc === "'")
                        value += "'";
                    else if (esc === '"')
                        value += '"';
                    else
                        throw filterError('syntax_error', `不支持的字符串转义：\\${esc}`, i - 1);
                    i++;
                }
                else {
                    value += c;
                    i++;
                }
                if (value.length > MAX_STRING_LENGTH) {
                    throw filterError('expression_too_complex', `字符串字面量超过 ${MAX_STRING_LENGTH} 字符`, start);
                }
            }
            if (!closed) {
                throw filterError('syntax_error', '字符串字面量未闭合', start);
            }
            pushToken({ type: 'str', value, pos: start });
            continue;
        }
        if (ch >= '0' && ch <= '9') {
            i++;
            while (i < len && source[i] >= '0' && source[i] <= '9')
                i++;
            if (source[i] === '.') {
                if (!(source[i + 1] >= '0' && source[i + 1] <= '9')) {
                    throw filterError('syntax_error', '小数点后缺少数字', i);
                }
                i++;
                while (i < len && source[i] >= '0' && source[i] <= '9')
                    i++;
            }
            const next = source[i];
            if (next !== undefined && /[A-Za-z_$.]/.test(next)) {
                throw filterError('syntax_error', '数字字面量格式不合法', i);
            }
            const num = Number(source.slice(start, i));
            if (!Number.isFinite(num)) {
                throw filterError('syntax_error', '数字字面量超出范围', start);
            }
            pushToken({ type: 'num', value: num, pos: start });
            continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
            i++;
            while (i < len && /[A-Za-z0-9_$]/.test(source[i]))
                i++;
            pushToken({ type: 'ident', value: source.slice(start, i), pos: start });
            continue;
        }
        const three = source.slice(i, i + 3);
        if (three === '===' || three === '!==') {
            i += 3;
            pushToken({ type: 'op', value: three, pos: start });
            continue;
        }
        const two = source.slice(i, i + 2);
        if (two === '==' || two === '!=' || two === '>=' || two === '<=' || two === '&&' || two === '||') {
            i += 2;
            pushToken({ type: 'op', value: two, pos: start });
            continue;
        }
        if ('()[],.!<>'.includes(ch)) {
            i++;
            pushToken({ type: 'op', value: ch, pos: start });
            continue;
        }
        throw filterError('syntax_error', `不支持的字符：${ch}`, start);
    }
    tokens.push({ type: 'eof', pos: len });
    return tokens;
}
class Parser {
    tokens;
    index;
    nodeCount;
    depth;
    constructor(tokens) {
        this.tokens = tokens;
        this.index = 0;
        this.nodeCount = 0;
        this.depth = 0;
    }
    peek() {
        return this.tokens[this.index];
    }
    consume() {
        return this.tokens[this.index++];
    }
    addNode(node) {
        this.nodeCount++;
        if (this.nodeCount > MAX_AST_NODES) {
            throw filterError('expression_too_complex', `AST 节点数超过 ${MAX_AST_NODES}`, node.pos || 0);
        }
        return node;
    }
    enterDepth(pos) {
        this.depth++;
        if (this.depth > MAX_DEPTH) {
            throw filterError('expression_too_complex', `嵌套层数超过 ${MAX_DEPTH}`, pos);
        }
    }
    leaveDepth() {
        this.depth--;
    }
    parse() {
        if (this.peek().type === 'eof') {
            throw filterError('syntax_error', '表达式为空', 0);
        }
        const node = this.parseOr();
        const rest = this.peek();
        if (rest.type !== 'eof') {
            throw filterError('syntax_error', '表达式存在多余字符', rest.pos);
        }
        return node;
    }
    parseOr() {
        let left = this.parseAnd();
        while (this.peek().type === 'op' && this.peek().value === '||') {
            const opTok = this.consume();
            const right = this.parseAnd();
            left = this.addNode({ type: 'logical', op: '||', left, right, pos: opTok.pos });
        }
        return left;
    }
    parseAnd() {
        let left = this.parseComparison();
        while (this.peek().type === 'op' && this.peek().value === '&&') {
            const opTok = this.consume();
            const right = this.parseComparison();
            left = this.addNode({ type: 'logical', op: '&&', left, right, pos: opTok.pos });
        }
        return left;
    }
    parseComparison() {
        const left = this.parseUnary();
        const tok = this.peek();
        if (tok.type === 'op' && COMPARE_OPS.includes(tok.value)) {
            const opTok = this.consume();
            const right = this.parseUnary();
            const next = this.peek();
            if (next.type === 'op' && COMPARE_OPS.includes(next.value)) {
                throw filterError('syntax_error', '比较不可链式', next.pos);
            }
            return this.addNode({ type: 'compare', op: opTok.value, left, right, pos: opTok.pos });
        }
        return left;
    }
    parseUnary() {
        const tok = this.peek();
        if (tok.type === 'op' && tok.value === '!') {
            this.consume();
            this.enterDepth(tok.pos);
            const arg = this.parseUnary();
            this.leaveDepth();
            return this.addNode({ type: 'not', arg, pos: tok.pos });
        }
        return this.parsePostfix();
    }
    parsePostfix() {
        let node = this.parsePrimary();
        const dot = this.peek();
        if (dot.type === 'op' && dot.value === '.') {
            this.consume();
            const methodTok = this.peek();
            if (methodTok.type !== 'ident') {
                throw filterError('syntax_error', '属性访问缺少方法名', methodTok.pos);
            }
            if (!METHODS.includes(methodTok.value)) {
                throw filterError('unsupported_method', `不支持的方法：${methodTok.value}`, methodTok.pos);
            }
            this.consume();
            const openTok = this.peek();
            if (!(openTok.type === 'op' && openTok.value === '(')) {
                throw filterError('syntax_error', '方法调用缺少左括号', openTok.pos);
            }
            this.consume();
            this.enterDepth(openTok.pos);
            if (this.peek().type === 'op' && this.peek().value === ')') {
                throw filterError('syntax_error', '方法调用缺少参数', this.peek().pos);
            }
            const arg = this.parseOr();
            const closeTok = this.peek();
            if (!(closeTok.type === 'op' && closeTok.value === ')')) {
                throw filterError('syntax_error', '方法调用括号未闭合', closeTok.pos);
            }
            this.consume();
            this.leaveDepth();
            node = this.addNode({
                type: 'method',
                method: methodTok.value,
                target: node,
                arg,
                pos: dot.pos,
            });
            const chain = this.peek();
            if (chain.type === 'op' && chain.value === '.') {
                throw filterError('unsupported_method', '方法不可链式调用', chain.pos);
            }
        }
        return node;
    }
    parsePrimary() {
        const tok = this.peek();
        if (tok.type === 'op' && tok.value === '(') {
            this.consume();
            this.enterDepth(tok.pos);
            const inner = this.parseOr();
            const closeTok = this.peek();
            if (!(closeTok.type === 'op' && closeTok.value === ')')) {
                throw filterError('syntax_error', '括号未闭合', closeTok.pos);
            }
            this.consume();
            this.leaveDepth();
            return inner;
        }
        if (tok.type === 'op' && tok.value === '[') {
            return this.parseArray();
        }
        if (tok.type === 'str') {
            this.consume();
            return this.addNode({ type: 'literal', value: tok.value, pos: tok.pos });
        }
        if (tok.type === 'num') {
            this.consume();
            return this.addNode({ type: 'literal', value: tok.value, pos: tok.pos });
        }
        if (tok.type === 'ident') {
            const word = tok.value;
            if (word === 'true' || word === 'false') {
                this.consume();
                return this.addNode({ type: 'literal', value: word === 'true', pos: tok.pos });
            }
            if (word === 'session') {
                this.consume();
                const dot = this.peek();
                if (!(dot.type === 'op' && dot.value === '.')) {
                    throw filterError('syntax_error', 'session 后必须为 . 字段', tok.pos);
                }
                this.consume();
                const fieldTok = this.peek();
                if (fieldTok.type !== 'ident') {
                    throw filterError('syntax_error', 'session 后缺少字段名', fieldTok.pos);
                }
                if (!FIELDS.includes(fieldTok.value)) {
                    throw filterError('unsupported_field', `不支持的字段：${fieldTok.value}`, fieldTok.pos);
                }
                this.consume();
                return this.addNode({ type: 'field', field: fieldTok.value, pos: fieldTok.pos });
            }
            throw filterError('unsupported_identifier', `不支持的标识符：${word}`, tok.pos);
        }
        if (tok.type === 'eof') {
            throw filterError('syntax_error', '表达式不完整', tok.pos);
        }
        throw filterError('syntax_error', `此处不能出现 ${tok.value}`, tok.pos);
    }
    parseArray() {
        const openTok = this.consume();
        this.enterDepth(openTok.pos);
        const items = [];
        if (this.peek().type === 'op' && this.peek().value === ']') {
            this.consume();
            this.leaveDepth();
            return this.addNode({ type: 'array', items, pos: openTok.pos });
        }
        while (true) {
            const item = this.parseArrayLiteral();
            items.push(item);
            if (items.length > MAX_ARRAY_ITEMS) {
                throw filterError('expression_too_complex', `数组字面量超过 ${MAX_ARRAY_ITEMS} 项`, item.pos || 0);
            }
            const next = this.peek();
            if (next.type === 'op' && next.value === ',') {
                this.consume();
                const after = this.peek();
                if (after.type === 'op' && after.value === ']') {
                    this.consume();
                    break;
                }
                continue;
            }
            if (next.type === 'op' && next.value === ']') {
                this.consume();
                break;
            }
            throw filterError('syntax_error', '数组字面量格式不合法', next.pos);
        }
        this.leaveDepth();
        return this.addNode({ type: 'array', items, pos: openTok.pos });
    }
    parseArrayLiteral() {
        const tok = this.peek();
        if (tok.type === 'str') {
            this.consume();
            return this.addNode({ type: 'literal', value: tok.value, pos: tok.pos });
        }
        if (tok.type === 'num') {
            this.consume();
            return this.addNode({ type: 'literal', value: tok.value, pos: tok.pos });
        }
        if (tok.type === 'ident' && (tok.value === 'true' || tok.value === 'false')) {
            this.consume();
            return this.addNode({ type: 'literal', value: tok.value === 'true', pos: tok.pos });
        }
        throw filterError('syntax_error', '数组元素只能是字面量', tok.pos);
    }
}
function parseSource(source) {
    const tokens = tokenize(source);
    const parser = new Parser(tokens);
    return parser.parse();
}
const compileCache = new Map();
export function getPluginFilterCacheStats() {
    return { size: compileCache.size, capacity: MAX_CACHE_ENTRIES };
}
export function validatePluginFilterExpression(raw) {
    if (typeof raw !== 'string') {
        return { ok: false, error: 'bad_request', message: '表达式必须是字符串', pos: 0 };
    }
    if (raw.length > MAX_EXPRESSION_LENGTH) {
        return {
            ok: false,
            error: 'expression_too_long',
            message: `表达式超过 ${MAX_EXPRESSION_LENGTH} 字符`,
            pos: MAX_EXPRESSION_LENGTH,
        };
    }
    let source;
    try {
        source = stripWrappers(raw);
    }
    catch (err) {
        return errorResult(err);
    }
    if (source === '') {
        return { ok: true, expression: '' };
    }
    if (source.length > MAX_EXPRESSION_LENGTH) {
        return {
            ok: false,
            error: 'expression_too_long',
            message: `表达式超过 ${MAX_EXPRESSION_LENGTH} 字符`,
            pos: MAX_EXPRESSION_LENGTH,
        };
    }
    try {
        parseSource(source);
    }
    catch (err) {
        return errorResult(err);
    }
    return { ok: true, expression: source };
}
export function compilePluginFilter(expression) {
    if (typeof expression !== 'string') {
        throw filterError('bad_request', '表达式必须是字符串', 0);
    }
    if (expression.length > MAX_EXPRESSION_LENGTH) {
        throw filterError('expression_too_long', `表达式超过 ${MAX_EXPRESSION_LENGTH} 字符`, MAX_EXPRESSION_LENGTH);
    }
    const source = stripWrappers(expression);
    if (source === '') {
        throw filterError('syntax_error', '表达式为空', 0);
    }
    const cached = compileCache.get(source);
    if (cached) {
        compileCache.delete(source);
        compileCache.set(source, cached);
        return cached;
    }
    const ast = parseSource(source);
    compileCache.set(source, ast);
    if (compileCache.size > MAX_CACHE_ENTRIES) {
        const oldest = compileCache.keys().next().value;
        if (oldest !== undefined)
            compileCache.delete(oldest);
    }
    return ast;
}
function isCompiledAst(value) {
    return value !== null && typeof value === 'object' && typeof value.type === 'string';
}
function resolveAst(value) {
    if (typeof value === 'string')
        return compilePluginFilter(value);
    if (isCompiledAst(value))
        return value;
    throw filterError('bad_request', '未知或非法的过滤器表达式', 0);
}
function toBool(value) {
    return Boolean(value);
}
function equalValues(a, b) {
    if (typeof a === 'boolean' || typeof b === 'boolean') {
        return Boolean(a) === Boolean(b);
    }
    if (typeof a === 'number' && typeof b === 'number') {
        return a === b;
    }
    return String(a) === String(b);
}
function parseFiniteDecimal(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== 'string')
        return null;
    const s = value.trim();
    if (!s)
        return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s))
        return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}
function compareCodeUnits(a, b) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const x = a.charCodeAt(i);
        const y = b.charCodeAt(i);
        if (x !== y)
            return x < y ? -1 : 1;
    }
    if (a.length === b.length)
        return 0;
    return a.length < b.length ? -1 : 1;
}
function compareOrdered(a, b) {
    const na = parseFiniteDecimal(a);
    const nb = parseFiniteDecimal(b);
    if (na !== null && nb !== null) {
        if (na < nb)
            return -1;
        if (na > nb)
            return 1;
        return 0;
    }
    return compareCodeUnits(String(a), String(b));
}
function readField(field, snapshot) {
    switch (field) {
        case 'kind':
            return typeof snapshot.kind === 'string' ? snapshot.kind : '';
        case 'isDirect':
            return typeof snapshot.isDirect === 'boolean' ? snapshot.isDirect : false;
        case 'chatId':
            return typeof snapshot.chatId === 'string' ? snapshot.chatId : '';
        case 'groupId':
            return typeof snapshot.groupId === 'string' ? snapshot.groupId : '';
        case 'guildId':
            return typeof snapshot.guildId === 'string' ? snapshot.guildId : '';
        case 'channelId':
            return typeof snapshot.channelId === 'string' ? snapshot.channelId : '';
        case 'userId':
            return typeof snapshot.userId === 'string' ? snapshot.userId : '';
        case 'botId':
            return typeof snapshot.botId === 'string' ? snapshot.botId : '';
        case 'isCommand':
            return typeof snapshot.isCommand === 'boolean' ? snapshot.isCommand : false;
        case 'command':
            return typeof snapshot.command === 'string' ? snapshot.command : '';
        case 'level':
            return typeof snapshot.level === 'number' && Number.isFinite(snapshot.level)
                ? snapshot.level
                : NO_PERMISSION_LEVEL;
        case 'isOwner':
            return typeof snapshot.isOwner === 'boolean' ? snapshot.isOwner : false;
        case 'mentioned':
            return typeof snapshot.mentioned === 'boolean' ? snapshot.mentioned : false;
        default:
            throw filterError('bad_request', `未知字段：${field}`, 0);
    }
}
function evalNode(node, snapshot) {
    if (!node || typeof node !== 'object') {
        throw filterError('bad_request', '非法 AST 节点', 0);
    }
    switch (node.type) {
        case 'literal':
            return node.value;
        case 'array': {
            const items = Array.isArray(node.items) ? node.items : [];
            return items.map((item) => evalNode(item, snapshot));
        }
        case 'field':
            return readField(String(node.field), snapshot);
        case 'not':
            return !toBool(evalNode(node.arg, snapshot));
        case 'logical': {
            const leftValue = toBool(evalNode(node.left, snapshot));
            if (node.op === '&&') {
                return leftValue ? toBool(evalNode(node.right, snapshot)) : false;
            }
            if (node.op === '||') {
                return leftValue ? true : toBool(evalNode(node.right, snapshot));
            }
            throw filterError('bad_request', '未知逻辑运算符', 0);
        }
        case 'compare': {
            const leftValue = evalNode(node.left, snapshot);
            const rightValue = evalNode(node.right, snapshot);
            switch (node.op) {
                case '===':
                case '==':
                    return equalValues(leftValue, rightValue);
                case '!==':
                case '!=':
                    return !equalValues(leftValue, rightValue);
                case '>':
                    return compareOrdered(leftValue, rightValue) > 0;
                case '>=':
                    return compareOrdered(leftValue, rightValue) >= 0;
                case '<':
                    return compareOrdered(leftValue, rightValue) < 0;
                case '<=':
                    return compareOrdered(leftValue, rightValue) <= 0;
                default:
                    throw filterError('bad_request', '未知比较运算符', 0);
            }
        }
        case 'method': {
            const target = evalNode(node.target, snapshot);
            const arg = evalNode(node.arg, snapshot);
            switch (node.method) {
                case 'includes':
                    if (Array.isArray(target)) {
                        return target.some((item) => equalValues(item, arg));
                    }
                    return String(target).includes(String(arg));
                case 'startsWith':
                    if (Array.isArray(target))
                        return false;
                    return String(target).startsWith(String(arg));
                case 'endsWith':
                    if (Array.isArray(target))
                        return false;
                    return String(target).endsWith(String(arg));
                default:
                    throw filterError('bad_request', '未知方法', 0);
            }
        }
        default:
            throw filterError('bad_request', `未知节点类型：${String(node.type)}`, 0);
    }
}
export function evalPluginFilter(expressionOrAst, snapshot) {
    try {
        const ast = resolveAst(expressionOrAst);
        const snapshotObj = snapshot !== null && snapshot !== undefined && typeof snapshot === 'object' ? snapshot : {};
        return toBool(evalNode(ast, snapshotObj));
    }
    catch {
        return false;
    }
}
export function matchesPluginFilter(config, snapshot) {
    try {
        if (config === null || config === undefined)
            return true;
        if (typeof config === 'string') {
            return evalPluginFilter(config, snapshot);
        }
        if (typeof config !== 'object' || Array.isArray(config))
            return false;
        if (!hasOwnValue(config, 'expression'))
            return true;
        const rawExpression = config.expression;
        if (rawExpression === undefined || rawExpression === null)
            return true;
        if (typeof rawExpression !== 'string')
            return false;
        if (rawExpression.length > MAX_EXPRESSION_LENGTH)
            return false;
        let source;
        try {
            source = stripWrappers(rawExpression);
        }
        catch {
            return false;
        }
        if (source === '')
            return true;
        return evalPluginFilter(source, snapshot);
    }
    catch {
        return false;
    }
}
const FIELD_LABELS = {
    kind: '会话类型',
    isDirect: '是否私聊',
    chatId: '会话 ID',
    groupId: '群号',
    guildId: '频道 ID',
    channelId: '子频道 ID',
    userId: '用户 ID',
    botId: '机器人 ID',
    isCommand: '是否命令',
    command: '命令名',
    level: '等级',
    isOwner: '是否主人',
    mentioned: '是否被 @',
};
const BOOLEAN_FIELDS = {
    isDirect: true,
    isCommand: true,
    isOwner: true,
    mentioned: true,
};
function fieldLabel(field) {
    if (typeof field !== 'string' || !Object.prototype.hasOwnProperty.call(FIELD_LABELS, field)) {
        throw filterError('bad_request', `未知字段：${String(field)}`, 0);
    }
    return FIELD_LABELS[field];
}
function isBooleanField(field) {
    return typeof field === 'string' && BOOLEAN_FIELDS[field] === true;
}
function literalText(value) {
    if (typeof value === 'string') {
        let out = "'";
        for (let i = 0; i < value.length; i++) {
            const c = value[i];
            if (c === '\\')
                out += '\\\\';
            else if (c === "'")
                out += "\\'";
            else if (c === '\n')
                out += '\\n';
            else if (c === '\r')
                out += '\\r';
            else if (c === '\t')
                out += '\\t';
            else
                out += c;
        }
        return out + "'";
    }
    if (typeof value === 'boolean')
        return value ? '真' : '假';
    return String(value);
}
function atomText(node) {
    if (!node || typeof node !== 'object') {
        throw filterError('bad_request', '非法 AST 节点', 0);
    }
    switch (node.type) {
        case 'field':
            return fieldLabel(node.field);
        case 'literal':
            return literalText(node.value);
        case 'array':
            return arrayText(node);
        default:
            return describeNode(node);
    }
}
function arrayText(node) {
    const items = Array.isArray(node.items) ? node.items : [];
    return '[' + items.map((item) => atomText(item)).join('、') + ']';
}
function describeNode(node) {
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
        throw filterError('bad_request', '非法 AST 节点', 0);
    }
    switch (node.type) {
        case 'literal':
            if (typeof node.value === 'boolean')
                return node.value ? '为真' : '为假';
            return literalText(node.value);
        case 'array':
            return arrayText(node);
        case 'field': {
            const label = fieldLabel(node.field);
            return `${label} 为真`;
        }
        case 'not':
            return `非(${describeNode(node.arg)})`;
        case 'logical': {
            const left = childText(node.left);
            const right = childText(node.right);
            if (node.op === '&&')
                return `${left} 且 ${right}`;
            if (node.op === '||')
                return `${left} 或 ${right}`;
            throw filterError('bad_request', '未知逻辑运算符', 0);
        }
        case 'compare': {
            const leftNode = node.left;
            const rightNode = node.right;
            if (!leftNode || !rightNode) {
                throw filterError('bad_request', '比较节点不完整', 0);
            }
            const op = node.op;
            if (op === '===' || op === '==' || op === '!==' || op === '!=') {
                const negated = op === '!==' || op === '!=';
                if (rightNode.type === 'literal' && typeof rightNode.value === 'boolean') {
                    const truth = negated ? !rightNode.value : rightNode.value;
                    return `${atomText(leftNode)} ${truth ? '为真' : '为假'}`;
                }
                if (leftNode.type === 'literal' && typeof leftNode.value === 'boolean') {
                    const truth = negated ? !leftNode.value : leftNode.value;
                    return `${atomText(rightNode)} ${truth ? '为真' : '为假'}`;
                }
                return `${atomText(leftNode)} ${negated ? '不等于' : '等于'} ${atomText(rightNode)}`;
            }
            let symbol = '';
            if (op === '>')
                symbol = '>';
            else if (op === '>=')
                symbol = '≥';
            else if (op === '<')
                symbol = '<';
            else if (op === '<=')
                symbol = '≤';
            else
                throw filterError('bad_request', '未知比较运算符', 0);
            return `${atomText(leftNode)} ${symbol} ${atomText(rightNode)}`;
        }
        case 'method': {
            const targetText = atomText(node.target);
            const argText = atomText(node.arg);
            if (node.method === 'includes')
                return `${targetText} 包含 ${argText}`;
            if (node.method === 'startsWith')
                return `${targetText} 以 ${argText} 开头`;
            if (node.method === 'endsWith')
                return `${targetText} 以 ${argText} 结尾`;
            throw filterError('bad_request', '未知方法', 0);
        }
        default:
            throw filterError('bad_request', `未知节点类型：${node.type}`, 0);
    }
}
function childText(node) {
    const text = describeNode(node);
    if (node && typeof node === 'object' && node.type === 'logical') {
        return `(${text})`;
    }
    return text;
}
export function describePluginFilter(expressionOrAst) {
    try {
        const ast = resolveAst(expressionOrAst);
        const description = describeNode(ast);
        return { ok: true, description };
    }
    catch (err) {
        const info = errorResult(err);
        return {
            ok: false,
            description: '',
            error: info.error,
            message: info.message,
            pos: info.pos,
        };
    }
}
function isSafePluginId(pluginId) {
    if (typeof pluginId !== 'string' || !pluginId || pluginId.length > 64)
        return false;
    if (pluginId.includes('..') || /[\\/]/.test(pluginId))
        return false;
    return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(pluginId);
}
export function normalizePluginFilters(raw) {
    const filters = {};
    const errors = [];
    if (raw === null || raw === undefined) {
        return { filters, errors };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push({
            pluginId: '',
            code: 'bad_request',
            message: 'pluginFilters 必须是对象',
            pos: 0,
        });
        return { filters, errors };
    }
    const source = raw;
    for (const pluginId of Object.keys(source)) {
        try {
            if (!isSafePluginId(pluginId)) {
                errors.push({
                    pluginId,
                    code: 'bad_request',
                    message: '插件 id 不合法',
                    pos: 0,
                });
                continue;
            }
            const value = source[pluginId];
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
                errors.push({
                    pluginId,
                    code: 'bad_request',
                    message: '过滤器配置必须是对象',
                    pos: 0,
                });
                continue;
            }
            const entry = value;
            let prompt;
            if (entry.prompt !== undefined && entry.prompt !== null) {
                if (typeof entry.prompt !== 'string') {
                    errors.push({
                        pluginId,
                        code: 'bad_request',
                        message: 'prompt 必须是字符串',
                        pos: 0,
                    });
                    continue;
                }
                prompt = entry.prompt.slice(0, MAX_PROMPT_LENGTH);
            }
            if (typeof entry.expression !== 'string') {
                errors.push({
                    pluginId,
                    code: 'bad_request',
                    message: 'expression 必须是字符串',
                    pos: 0,
                });
                continue;
            }
            const checked = validatePluginFilterExpression(entry.expression);
            if (!checked.ok) {
                errors.push({
                    pluginId,
                    code: checked.error || 'syntax_error',
                    message: checked.message || '表达式无效',
                    pos: typeof checked.pos === 'number' ? checked.pos : 0,
                });
                continue;
            }
            const expression = checked.expression || '';
            if (expression === '') {
                continue;
            }
            const normalized = { expression };
            if (prompt !== undefined)
                normalized.prompt = prompt;
            Object.defineProperty(filters, pluginId, {
                value: normalized,
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        catch (err) {
            const info = errorResult(err);
            errors.push({
                pluginId,
                code: info.error,
                message: info.message,
                pos: info.pos,
            });
        }
    }
    return { filters, errors };
}
