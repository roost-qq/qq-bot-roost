/**
 * 仓库归属（唯一出口）
 * ====================
 * GitHub 的 roost 仓库在组织 `roost-qq` 下，Gitee 镜像仍在 `tdcq9594`
 * 个人账号下。两边 owner 不同，所有 Gitee 地址必须经 giteeRepoOf() 换算，
 * 不要在别处把 GitHub slug 直接拼进 gitee.com。
 *
 * 组织或账号改名只改这里；调用方一律引用常量。
 */
export const GH_OWNER: string = 'roost-qq';
export const GITEE_OWNER: string = 'tdcq9594';

export const FW_REPO: string = `${GH_OWNER}/qq-bot-roost`;
export const MARKET_REPO: string = `${GH_OWNER}/qq-bot-roost-plugins`;

/** GitHub slug（owner/name）→ Gitee 同名仓库的 slug */
export function giteeRepoOf(repo: string): string {
  const slug: string = String(repo ?? '');
  return slug.startsWith(`${GH_OWNER}/`)
    ? `${GITEE_OWNER}/${slug.slice(GH_OWNER.length + 1)}`
    : slug;
}
