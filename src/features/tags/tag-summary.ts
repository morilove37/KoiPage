/**
 * Join tag names for a one-line notice, capping the list so a cleanup of 80
 * orphans does not push the whole page down.
 *
 * 连接符按语言切换：中文用「、」，英文用「, 」——中文顿号出现在英文句子里
 * 会像乱码。`more` 是「等 N 个」的整段后缀，由调用方从字典取，避免在这里
 * 拼出半中半英的句子。
 */
export function summariseNames(
  names: readonly string[],
  joiner: string,
  more?: (count: number) => string,
  limit = 6,
): string {
  const shown = names.slice(0, limit).join(joiner);
  return names.length > limit && more ? `${shown}${more(names.length)}` : shown;
}
