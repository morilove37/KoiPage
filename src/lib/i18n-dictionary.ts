import type { Locale } from "./i18n";

/**
 * UI-chrome strings, keyed by dotted id and written for both supported locales.
 *
 * Every key must carry both languages: the settings page lets the user switch at
 * any time, so a half-translated entry would surface as a raw key in the UI. The
 * test in `tests/i18n.test.mjs` enforces non-empty values for both, and that the
 * English side never contains Chinese characters — that last check is what
 * catches a label that was copied over and never translated.
 *
 * English is written as English, not as a transliteration of the Chinese — the
 * sidebar is the first thing an English user reads, and machine-flavoured labels
 * ("Practical Tool", "Tag Management") are what make an app feel foreign.
 *
 * Key shape: `group.camelCaseSegment[.camelCaseSegment]`. No dashes, no snake
 * case: `status.onHold`, not `status.on-hold`. The test pins the pattern so a
 * stray kebab key cannot slip in.
 *
 * Groups, in file order:
 *   app / nav      shell chrome
 *   common         verbs shared by every page
 *   page           page titles and one-line descriptions
 *   status         game status vocabulary
 *   time           units and relative timestamps
 *   tags           tags page
 *   friends        friends page and friend profile
 *   tools          tools page (archive, downloader, locale, Luna, Magpie)
 *   player         media player page
 *   home           home page
 *   ui             defaults owned by src/components/ui
 *   error/empty/confirm   cross-page copy
 *   settings       settings page fragments (the page itself is owned elsewhere)
 */
/**
 * One dictionary row: both locales are required, `enOne` is not.
 *
 * `enOne` holds the singular English form and is only consulted when the lookup
 * locale is English and `{count}` is exactly 1 — "1 game" instead of "1 games".
 * Chinese has no such distinction, so the field is English-only and most rows
 * leave it out. Keeping it beside `en` (rather than a separate table) means a
 * translator editing a counted string sees both forms at once.
 */
export type DictionaryEntry = Record<Locale, string> & { enOne?: string };

export const DICTIONARY: Record<string, DictionaryEntry> = {
  // ── App / navigation ──────────────────────────────────────────────────────
  "app.name": { "zh-CN": "恋页", en: "KoiPage" },

  "nav.aria": { "zh-CN": "主导航", en: "Main navigation" },
  "nav.home": { "zh-CN": "首页", en: "Home" },
  "nav.library": { "zh-CN": "游戏库", en: "Library" },
  "nav.folders": { "zh-CN": "游戏文件夹", en: "Folders" },
  "nav.player": { "zh-CN": "播放器", en: "Player" },
  "nav.insights": { "zh-CN": "游玩回顾", en: "Insights" },
  "nav.tools": { "zh-CN": "实用工具", en: "Tools" },
  "nav.tags": { "zh-CN": "标签管理", en: "Tags" },
  "nav.friends": { "zh-CN": "好友", en: "Friends" },
  "nav.settings": { "zh-CN": "设置", en: "Settings" },

  // ── Common verbs ──────────────────────────────────────────────────────────
  "common.save": { "zh-CN": "保存", en: "Save" },
  "common.cancel": { "zh-CN": "取消", en: "Cancel" },
  "common.delete": { "zh-CN": "删除", en: "Delete" },
  "common.confirm": { "zh-CN": "确认", en: "Confirm" },
  "common.retry": { "zh-CN": "重试", en: "Retry" },
  "common.close": { "zh-CN": "关闭", en: "Close" },
  "common.edit": { "zh-CN": "编辑", en: "Edit" },
  "common.search": { "zh-CN": "搜索", en: "Search" },
  "common.refresh": { "zh-CN": "刷新", en: "Refresh" },
  "common.reset": { "zh-CN": "重置", en: "Reset" },
  "common.apply": { "zh-CN": "应用", en: "Apply" },
  "common.enabled": { "zh-CN": "已启用", en: "On" },
  "common.disabled": { "zh-CN": "已停用", en: "Off" },
  "common.empty": { "zh-CN": "暂无内容", en: "Nothing here yet" },
  "common.loading": { "zh-CN": "加载中…", en: "Loading…" },

  "common.add": { "zh-CN": "添加", en: "Add" },
  "common.remove": { "zh-CN": "移除", en: "Remove" },
  "common.rename": { "zh-CN": "重命名", en: "Rename" },
  "common.copy": { "zh-CN": "复制", en: "Copy" },
  "common.copied": { "zh-CN": "已复制", en: "Copied" },
  "common.paste": { "zh-CN": "粘贴", en: "Paste" },
  "common.import": { "zh-CN": "导入", en: "Import" },
  "common.export": { "zh-CN": "导出", en: "Export" },
  "common.open": { "zh-CN": "打开", en: "Open" },
  "common.download": { "zh-CN": "下载", en: "Download" },
  "common.upload": { "zh-CN": "上传", en: "Upload" },
  "common.select": { "zh-CN": "选择", en: "Select" },
  "common.selectAll": { "zh-CN": "全选", en: "Select all" },
  "common.clear": { "zh-CN": "清除", en: "Clear" },
  "common.back": { "zh-CN": "返回", en: "Back" },
  "common.next": { "zh-CN": "下一个", en: "Next" },
  "common.previous": { "zh-CN": "上一个", en: "Previous" },
  "common.done": { "zh-CN": "完成", en: "Done" },
  "common.yes": { "zh-CN": "是", en: "Yes" },
  "common.no": { "zh-CN": "否", en: "No" },
  "common.ok": { "zh-CN": "好", en: "OK" },
  "common.none": { "zh-CN": "无", en: "None" },
  "common.all": { "zh-CN": "全部", en: "All" },
  "common.more": { "zh-CN": "更多", en: "More" },
  "common.less": { "zh-CN": "收起", en: "Less" },
  "common.expand": { "zh-CN": "展开", en: "Expand" },
  "common.collapse": { "zh-CN": "收起", en: "Collapse" },
  "common.create": { "zh-CN": "新建", en: "Create" },
  "common.merge": { "zh-CN": "合并", en: "Merge" },
  "common.alias": { "zh-CN": "别名", en: "Alias" },
  "common.filter": { "zh-CN": "筛选", en: "Filter" },
  "common.sort": { "zh-CN": "排序", en: "Sort" },
  "common.view": { "zh-CN": "视图", en: "View" },
  "common.gridView": { "zh-CN": "网格视图", en: "Grid view" },
  "common.listView": { "zh-CN": "列表视图", en: "List view" },
  "common.actions": { "zh-CN": "操作", en: "Actions" },
  "common.name": { "zh-CN": "名称", en: "Name" },
  "common.description": { "zh-CN": "说明", en: "Description" },
  "common.status": { "zh-CN": "状态", en: "Status" },
  "common.count": { "zh-CN": "数量", en: "Count" },
  "common.unknown": { "zh-CN": "未知", en: "Unknown" },
  "common.optional": { "zh-CN": "可选", en: "Optional" },
  "common.required": { "zh-CN": "必填", en: "Required" },

  // ── Page titles ───────────────────────────────────────────────────────────
  "page.home.title": { "zh-CN": "首页", en: "Home" },
  "page.home.description": {
    "zh-CN": "上次玩到哪儿，就从哪儿继续。",
    en: "Pick up the story where you left off.",
  },
  "page.library.title": { "zh-CN": "游戏库", en: "Library" },
  "page.library.description": {
    "zh-CN": "收藏、筛选、整理你的全部作品。",
    en: "Everything you own, sorted and searchable.",
  },
  "page.folders.title": { "zh-CN": "游戏文件夹", en: "Folders" },
  "page.folders.description": {
    "zh-CN": "按文件夹查看已经入库的游戏。",
    en: "Browse what you own by the folder it lives in.",
  },
  "page.insights.title": { "zh-CN": "游玩回顾", en: "Insights" },
  "page.insights.description": {
    "zh-CN": "这一年玩了什么，都在这里。",
    en: "What you played, and how much of it.",
  },
  "page.player.title": { "zh-CN": "播放器", en: "Player" },
  "page.player.description": {
    "zh-CN": "播放宣传片与原声带。",
    en: "Trailers and soundtracks, in one place.",
  },
  "page.tools.title": { "zh-CN": "实用工具", en: "Tools" },
  "page.tools.description": {
    "zh-CN": "解压、下载、转区、翻译与窗口缩放。",
    en: "Unpack, download, switch locale, translate, and scale.",
  },
  "page.tags.title": { "zh-CN": "标签管理", en: "Tags" },
  "page.tags.description": {
    "zh-CN": "合并、改名、清理，让标签保持干净。",
    en: "Merge, rename and prune so the list stays useful.",
  },
  "page.friends.title": { "zh-CN": "好友", en: "Friends" },
  "page.friends.description": {
    "zh-CN": "与同好相聚，发现彼此的游戏时光。",
    en: "See what your friends are playing right now.",
  },
  "page.friendProfile.title": { "zh-CN": "好友主页", en: "Friend profile" },
  "page.friendProfile.description": {
    "zh-CN": "对方公开的收藏与最近游玩。",
    en: "Their shared library and recent sessions.",
  },
  "page.settings.title": { "zh-CN": "设置", en: "Settings" },
  "page.settings.description": {
    "zh-CN": "外观、数据、账号与语言。",
    en: "Appearance, data, account and language.",
  },
  "page.detail.title": { "zh-CN": "游戏详情", en: "Game details" },
  "page.detail.description": {
    "zh-CN": "封面、信息、标签与游玩记录。",
    en: "Cover, metadata, tags and play history.",
  },

  // ── Game status vocabulary ────────────────────────────────────────────────
  "status.unplayed": { "zh-CN": "未开始", en: "Unplayed" },
  "status.wishlist": { "zh-CN": "想玩", en: "Wishlist" },
  "status.playing": { "zh-CN": "游玩中", en: "Playing" },
  "status.completed": { "zh-CN": "已通关", en: "Completed" },
  "status.onHold": { "zh-CN": "搁置", en: "On hold" },
  "status.dropped": { "zh-CN": "弃坑", en: "Dropped" },

  // ── Time ──────────────────────────────────────────────────────────────────
  "time.minute": { "zh-CN": "分钟", en: "minute" },
  "time.hour": { "zh-CN": "小时", en: "hour" },
  "time.day": { "zh-CN": "天", en: "day" },
  "time.week": { "zh-CN": "周", en: "week" },
  "time.month": { "zh-CN": "个月", en: "month" },
  "time.year": { "zh-CN": "年", en: "year" },
  "time.secondsAgo": { "zh-CN": "{count} 秒前", en: "{count} seconds ago", enOne: "{count} second ago" },
  "time.minutesAgo": { "zh-CN": "{count} 分钟前", en: "{count} minutes ago", enOne: "{count} minute ago" },
  "time.hoursAgo": { "zh-CN": "{count} 小时前", en: "{count} hours ago", enOne: "{count} hour ago" },
  "time.daysAgo": { "zh-CN": "{count} 天前", en: "{count} days ago", enOne: "{count} day ago" },
  "time.never": { "zh-CN": "从未", en: "Never" },
  "time.today": { "zh-CN": "今天", en: "Today" },
  "time.yesterday": { "zh-CN": "昨天", en: "Yesterday" },

  // ── Tags page ─────────────────────────────────────────────────────────────
  "tags.title": { "zh-CN": "标签管理", en: "Tags" },
  "tags.empty": {
    "zh-CN": "还没有标签。用标签给游戏分类，比如「已汉化」「剧情向」「全年龄」。",
    en: "No tags yet. Group games by things like translation status, genre or age rating.",
  },
  "tags.search": { "zh-CN": "搜索标签", en: "Search tags" },
  "tags.sort": { "zh-CN": "标签排序", en: "Sort tags" },
  "tags.mostUsed": { "zh-CN": "常用标签", en: "Top tags" },
  "tags.sortDefault": { "zh-CN": "默认排序", en: "Default order" },
  "tags.sortMost": { "zh-CN": "使用最多", en: "Most used" },
  "tags.sortLeast": { "zh-CN": "使用最少", en: "Least used" },
  "tags.sortName": { "zh-CN": "按名称", en: "By name" },
  "tags.collapseAll": { "zh-CN": "全部收起", en: "Collapse all" },
  "tags.searchPlaceholder": {
    "zh-CN": "搜索标签名称，多个关键词用空格分隔",
    en: "Search tag names; separate several keywords with spaces",
  },
  "tags.searchModeAll": { "zh-CN": "同时满足", en: "Match all" },
  "tags.searchModeAny": { "zh-CN": "任一命中", en: "Match any" },
  "tags.searchModeAllHint": {
    "zh-CN": "当前：同时满足所有关键词，点击改为任一命中",
    en: "Matching every keyword — click to match any of them",
  },
  "tags.searchModeAnyHint": {
    "zh-CN": "当前：任一关键词命中即可，点击改为同时满足",
    en: "Matching any keyword — click to require all of them",
  },
  "tags.merge": { "zh-CN": "合并", en: "Merge" },
  "tags.alias": { "zh-CN": "别名", en: "Alias" },
  "tags.aliasHint": { "zh-CN": "添加别名或合并到其他标签", en: "Add an alias, or merge into another tag" },
  "tags.deleteConfirm": {
    "zh-CN": "这些标签与游戏的关联会一并移除，游戏和游玩记录保留。删除后无法恢复。",
    en: "The links to games are removed too. The games and their play history stay. This cannot be undone.",
  },
  "tags.deleteTitle": { "zh-CN": "删除标签？", en: "Delete this tag?" },
  "tags.deleteManyTitle": { "zh-CN": "删除 {count} 个标签？", en: "Delete {count} tags?", enOne: "Delete {count} tag?" },
  "tags.deleteBody": {
    "zh-CN": "将删除 {count} 个标签：{names}。",
    en: "Deleting {count} tags: {names}.",
    enOne: "Deleting {count} tag: {names}.",
  },
  "tags.deleting": { "zh-CN": "删除中…", en: "Deleting…" },
  "tags.confirmDelete": { "zh-CN": "确定删除", en: "Delete" },
  "tags.count": { "zh-CN": "共 {count} 个标签", en: "{count} tags", enOne: "{count} tag" },
  "tags.create": { "zh-CN": "新建标签", en: "New tag" },
  "tags.createAction": { "zh-CN": "新建", en: "Create" },
  "tags.name": { "zh-CN": "名称", en: "Name" },
  "tags.namePlaceholder": { "zh-CN": "例如：纯爱 / NTR / 汉化", en: "e.g. romance, NTR, fan-translated" },
  "tags.nameRequired": { "zh-CN": "标签名不能为空。", en: "A tag needs a name." },
  "tags.nameExists": { "zh-CN": "标签「{name}」已存在。", en: "A tag named {name} already exists." },
  "tags.created": {
    "zh-CN": "已创建标签「{name}」。它还没有被任何游戏使用，下次进入本页时会被自动清理。",
    en: "Created {name}. No game uses it yet, so it will be pruned next time you open this page.",
  },
  "tags.updated": { "zh-CN": "标签已更新。", en: "Tag updated." },
  "tags.deleted": {
    "zh-CN": "已删除 {count} 个标签，游戏和游玩记录保留。",
    en: "Deleted {count} tags. Games and play history are untouched.",
    enOne: "Deleted {count} tag. Games and play history are untouched.",
  },
  "tags.deleteFailed": {
    "zh-CN": "{count} 个标签删除失败，可重试：{names}",
    en: "{count} tags could not be deleted. Try again: {names}",
    enOne: "{count} tag could not be deleted. Try again: {names}",
  },
  "tags.multiSelect": { "zh-CN": "多选删除", en: "Select to delete" },
  "tags.cancelSelect": { "zh-CN": "取消多选", en: "Stop selecting" },
  "tags.selectedCount": {
    "zh-CN": "已选 {selected} / {total} 个标签",
    en: "{selected} of {total} tags selected",
  },
  "tags.selectAllMatching": { "zh-CN": "全选匹配项", en: "Select matches" },
  "tags.clearSelection": { "zh-CN": "清空选择", en: "Clear selection" },
  "tags.deleteSelected": { "zh-CN": "删除选中（{count}）", en: "Delete {count}" },
  "tags.located": { "zh-CN": "已定位", en: "Located" },
  "tags.usedCount": { "zh-CN": "{count} 部", en: "{count} games", enOne: "{count} game" },
  "tags.unused": { "zh-CN": "未使用", en: "Unused" },
  "tags.noGames": {
    "zh-CN": "还没有游戏使用这个标签；下次进入本页时它会被自动删除。",
    en: "No game uses this tag yet; it will be pruned the next time you open this page.",
  },
  "tags.taggedGames": {
    "zh-CN": "使用该标签的作品（{count}）· 与游戏库相同的展示方式",
    en: "Games with this tag ({count}), shown the same way as the library",
  },
  "tags.merged": { "zh-CN": "已合并到「{name}」。", en: "Merged into {name}." },
  "tags.mergedGeneric": { "zh-CN": "已合并标签。", en: "Tags merged." },
  "tags.missing": {
    "zh-CN": "这个标签已被删除或不再被游戏使用。",
    en: "This tag was deleted, or no game uses it any more.",
  },
  "tags.clearSearch": { "zh-CN": "清除搜索", en: "Clear search" },
  "tags.headerTag": { "zh-CN": "标签", en: "Tag" },
  "tags.headerUsage": { "zh-CN": "使用中", en: "Used by" },
  "tags.headerActions": { "zh-CN": "操作", en: "Actions" },
  "tags.unmatchedTitle": { "zh-CN": "没有匹配「{query}」的标签", en: "No tags match {query}" },
  "tags.unmatchedHint": {
    "zh-CN": "搜索会同时匹配显示名称和原名称；多个关键词用空格分隔，要求全部命中。",
    en: "Search looks at both the display name and the original name; several keywords must all match.",
  },
  "tags.unmatchedAllHint": {
    "zh-CN": "没有标签同时含这些关键词。游戏可以同时带多个标签，所以换到游戏库里按「同时包含」筛选，结果就在那里。",
    en: "No single tag holds all of those keywords. Games can carry several tags, so filter the library by \"contains all\" instead.",
  },
  "tags.gameModeTitle": {
    "zh-CN": "没有同时带「{query}」这些标签的游戏",
    en: "No game carries all of {query}",
  },
  "tags.gameModeKeywordHint": {
    "zh-CN": "有关键词没有匹配到任何标签，因此没有作品能同时满足。可以换个关键词，或改成「任一命中」。",
    en: "One keyword matched no tag at all, so nothing can satisfy all of them. Try another keyword, or switch to \"match any\".",
  },
  "tags.gameModeHint": {
    "zh-CN": "游戏可以同时带多个标签，但库里还没有作品把它们凑齐。改成「任一命中」可以放宽范围。",
    en: "Games can carry several tags, but nothing in the library has this exact set. \"Match any\" widens the net.",
  },
  "tags.switchToAny": { "zh-CN": "改成「任一命中」", en: "Switch to \"match any\"" },
  "tags.filterInLibrary": { "zh-CN": "到游戏库按「同时包含」筛选", en: "Filter the library by \"contains all\"" },
  "tags.filterInLibraryAction": {
    "zh-CN": "在游戏库中筛出同时带这些标签的游戏",
    en: "Show these games in the library",
  },
  "tags.summary": { "zh-CN": "共 {count} 个标签", en: "{count} tags", enOne: "{count} tag" },
  "tags.summaryFiltered": {
    "zh-CN": "共 {total} 个标签 · 匹配 {matched} 个",
    en: "{total} tags · {matched} matching",
  },
  "tags.summaryMatched": {
    "zh-CN": "共 {tags} 个标签 · 同时带有这些标签的作品 {games} 部",
    en: "{tags} tags · {games} games carry all of them",
  },
  // 长列表被截断后的尾巴。中英文都靠前面补一个空格接上，所以值里不带前导空格。
  "tags.moreNames": { "zh-CN": "等 {count} 个", en: "and {count} more" },
  // 空态、行内可点区域的提示语。中文用「」包住用户输入的名字，英文改用双引号，
  // 因为英文里的「」会被读成引号以外的怪符号。
  "tags.emptyTitle": { "zh-CN": "还没有标签", en: "No tags yet" },
  "tags.gameModeResults": {
    "zh-CN": "同时带这些标签的作品（{count}）· 命中的标签已排到最前并标成主题色",
    en: "Games carrying all of these tags ({count}) — matched tags are pinned first and highlighted",
  },
  "tags.selectTag": { "zh-CN": "选择「{name}」", en: "Select {name}" },
  "tags.selectTagAria": { "zh-CN": "选择标签「{name}」", en: "Select the tag {name}" },
  "tags.expandTag": {
    "zh-CN": "点击展开使用「{name}」的作品",
    en: "Show the games tagged {name}",
  },
  "tags.collapseTag": {
    "zh-CN": "点击收起使用「{name}」的作品",
    en: "Hide the games tagged {name}",
  },
  "tags.cleaned": {
    "zh-CN": "已自动清理 {count} 个未使用标签：{names}",
    en: "Pruned {count} unused tags: {names}",
    enOne: "Pruned {count} unused tag: {names}",
  },
  "tags.cleanFailed": {
    "zh-CN": "有 {count} 个未使用标签清理失败：{names}",
    en: "{count} unused tags could not be pruned: {names}",
    enOne: "{count} unused tag could not be pruned: {names}",
  },
  "tags.listSeparator": { "zh-CN": "、", en: ", " },

  // ── Friends ───────────────────────────────────────────────────────────────
  "friends.title": { "zh-CN": "好友", en: "Friends" },
  "friends.description": {
    "zh-CN": "与同好相聚，发现彼此的游戏时光。",
    en: "See what your friends are playing right now.",
  },
  "friends.empty": {
    "zh-CN": "还没有好友，把你的好友码发给一起推 Galgame 的朋友吧。",
    en: "No friends yet — send your friend code to someone you play with.",
  },
  "friends.online": { "zh-CN": "在线", en: "Online" },
  "friends.offline": { "zh-CN": "离线", en: "Offline" },
  "friends.away": { "zh-CN": "离开", en: "Away" },
  "friends.sameGames": { "zh-CN": "共同游戏", en: "Games in common" },
  "friends.lastSeen": { "zh-CN": "上次在线 {time}", en: "Last seen {time}" },
  "friends.profile": { "zh-CN": "主页", en: "Profile" },
  "friends.request": { "zh-CN": "好友申请", en: "Friend request" },
  "friends.block": { "zh-CN": "屏蔽用户", en: "Block user" },
  "friends.unblock": { "zh-CN": "解除屏蔽", en: "Unblock" },
  "friends.remove": { "zh-CN": "删除好友", en: "Remove friend" },
  "friends.report": { "zh-CN": "举报", en: "Report" },
  "friends.login": { "zh-CN": "登录", en: "Sign in" },
  "friends.register": { "zh-CN": "注册", en: "Create account" },
  "friends.resetPassword": { "zh-CN": "重置密码", en: "Reset password" },
  "friends.logout": { "zh-CN": "退出登录", en: "Sign out" },
  "friends.username": { "zh-CN": "用户名", en: "Username" },
  "friends.nickname": { "zh-CN": "昵称", en: "Display name" },
  "friends.password": { "zh-CN": "密码", en: "Password" },
  "friends.newPassword": { "zh-CN": "新密码", en: "New password" },
  "friends.resetCode": { "zh-CN": "管理员提供的重置码", en: "Reset code from the admin" },
  "friends.friendCode": { "zh-CN": "好友码", en: "Friend code" },
  "friends.copyCode": { "zh-CN": "复制好友码", en: "Copy friend code" },
  "friends.codeCopied": { "zh-CN": "好友码已复制。", en: "Friend code copied." },
  "friends.myProfile": { "zh-CN": "我的游戏主页", en: "My profile" },
  "friends.viewProfile": { "zh-CN": "查看我的主页", en: "View my profile" },
  "friends.tabFriends": { "zh-CN": "我的好友", en: "Friends" },
  "friends.tabMail": { "zh-CN": "邮件", en: "Mail" },
  "friends.tabDiscover": { "zh-CN": "发现好友", en: "Discover" },
  "friends.tabSettings": { "zh-CN": "资料与隐私", en: "Profile & privacy" },
  "friends.requests": { "zh-CN": "好友申请", en: "Friend requests" },
  "friends.accept": { "zh-CN": "同意", en: "Accept" },
  "friends.reject": { "zh-CN": "拒绝", en: "Decline" },
  "friends.cancelRequest": { "zh-CN": "取消申请", en: "Cancel request" },
  "friends.add": { "zh-CN": "添加", en: "Add" },
  "friends.searchPlaceholder": {
    "zh-CN": "输入用户名或 16 位好友码",
    en: "Enter a username or 16-character friend code",
  },
  "friends.searchHint": {
    "zh-CN": "支持用户名前缀搜索，也可以输入对方的 16 位好友码精确定位。搜索结果需要确认后才会发送好友申请。",
    en: "Search by username prefix, or paste a 16-character friend code for an exact match. Nothing is sent until you confirm.",
  },
  "friends.noResults": {
    "zh-CN": "没有找到匹配的用户，请检查用户名或好友码。",
    en: "No user matched. Check the username or friend code.",
  },
  "friends.connected": { "zh-CN": "在线，与好友保持连接", en: "Connected to friends" },
  "friends.disconnected": { "zh-CN": "暂未连接", en: "Not connected" },
  "friends.invisible": { "zh-CN": "隐身中", en: "Invisible" },
  "friends.privacyTitle": { "zh-CN": "游玩状态与隐私", en: "Activity & privacy" },
  "friends.saveProfile": { "zh-CN": "保存资料", en: "Save profile" },
  "friends.changeAvatar": { "zh-CN": "更换头像", en: "Change avatar" },
  "friends.changePassword": { "zh-CN": "修改密码", en: "Change password" },
  "friends.updatePassword": { "zh-CN": "更新密码", en: "Update password" },
  "friends.hiddenGames": {
    "zh-CN": "隐藏指定作品 · 已选 {count} 部",
    en: "Hidden games · {count} selected",
  },
  "friends.statsPublic": { "zh-CN": "公开作品", en: "Shared games" },
  "friends.statsCompleted": { "zh-CN": "已通关", en: "Completed" },
  "friends.statsPlayTime": { "zh-CN": "累计游玩", en: "Total play time" },
  "friends.libraryTitle": { "zh-CN": "公开游戏库", en: "Shared library" },
  "friends.librarySearch": {
    "zh-CN": "搜索作品名称或原名",
    en: "Search by title or original title",
  },
  "friends.filterAll": { "zh-CN": "全部", en: "All" },
  "friends.libraryEmpty": {
    "zh-CN": "对方同步收藏后，作品会显示在这里。",
    en: "Games show up here once they sync their collection.",
  },
  "friends.libraryNotShared": {
    "zh-CN": "对方尚未公开游戏库",
    en: "This library is not shared",
  },
  "friends.libraryNotSharedSelf": { "zh-CN": "你尚未公开游戏库", en: "You have not shared your library" },
  "friends.libraryGated": {
    "zh-CN": "需先开启自己的公开游戏库后才能查看他人游戏库",
    en: "Share your own library first to browse someone else's",
  },
  "friends.loginRequired": {
    "zh-CN": "登录后查看好友主页",
    en: "Sign in to view a friend's profile",
  },
  // 好友主页（FriendProfilePage）专用：整页只有这些骨架文案接入了 i18n，
  // 作品标题/开发商/日期格式仍是数据本身，不翻译。
  "friends.loginRequiredBody": {
    "zh-CN": "返回好友列表登录，即可浏览好友公开的收藏。",
    en: "Sign in from the friends page to browse the collections your friends share.",
  },
  "friends.loginRequiredAction": { "zh-CN": "前往登录", en: "Sign in" },
  "friends.unavailableRetry": { "zh-CN": "重新读取", en: "Try again" },
  "friends.badgeSelf": { "zh-CN": "我的主页", en: "My profile" },
  "friends.badgeFriend": { "zh-CN": "好友主页", en: "Friend's profile" },
  "friends.sectionNavAria": { "zh-CN": "主页区块导航", en: "Profile sections" },
  "friends.historyNavLabel": { "zh-CN": "游玩记录", en: "Play history" },
  "friends.overlapTitle": { "zh-CN": "重合作品", en: "Games in common" },
  "friends.currentGamePrivate": {
    "zh-CN": "当前作品仅自己可见，分享仍遵循你的隐私设置。",
    en: "Only you can see this right now — sharing still follows your privacy settings.",
  },
  "friends.currentGameShared": { "zh-CN": "好友可见你的游玩状态。", en: "Friends can see what you are playing." },
  "friends.statsAria": { "zh-CN": "公开游戏库统计", en: "Shared library stats" },
  "friends.gamesUnit": { "zh-CN": "部", en: "games", enOne: "game" },
  "friends.libraryGatedBody": {
    "zh-CN": "为保护双方隐私，只有先开启自己的公开游戏库后，才能查看他人的游戏库。你仍然可以查看对方的在线状态和最近游玩记录。",
    en: "To protect both sides, you need to share your own library before browsing someone else's. Their online status and recent activity stay visible.",
  },
  "friends.libraryGatedAction": {
    "zh-CN": "前往好友页开启公开游戏库",
    en: "Turn on library sharing",
  },
  "friends.libraryNotSharedSelfBody": {
    "zh-CN": "在好友页的「资料与隐私」中开启公开游戏库后，好友才能在这里看到你的收藏。",
    en: "Turn on library sharing under Profile & privacy and friends will see your collection here.",
  },
  "friends.libraryNotSharedBody": {
    "zh-CN": "对方开启分享后，可以在这里查看作品、个人评分和累计游玩时长。",
    en: "Once they start sharing, their games, ratings and play time show up here.",
  },
  "friends.libraryFiltered": { "zh-CN": "符合条件的作品", en: "Matching games" },
  "friends.libraryUpdatingSuffix": { "zh-CN": "· 正在更新…", en: "· updating…" },
  "friends.filterEmptyTitle": { "zh-CN": "没有找到符合条件的作品", en: "No games match that filter" },
  "friends.filterEmptyBody": {
    "zh-CN": "试试其他关键词或游玩状态。",
    en: "Try a different keyword or status.",
  },
  "friends.libraryEmptyTitle": { "zh-CN": "公开游戏库暂时为空", en: "This library is empty for now" },
  "friends.statusFilterAria": { "zh-CN": "按游玩状态筛选", en: "Filter by play status" },
  "friends.paginationAria": { "zh-CN": "好友游戏库分页", en: "Shared library pages" },
  "friends.previousPage": { "zh-CN": "上一页", en: "Previous" },
  "friends.nextPage": { "zh-CN": "下一页", en: "Next" },
  "friends.coverMissing": { "zh-CN": "暂无封面", en: "No cover" },
  "friends.errorSession": {
    "zh-CN": "登录已失效，请返回好友列表重新登录。",
    en: "Your session expired — sign in again from the friends page.",
  },
  "friends.errorUnavailable": {
    "zh-CN": "暂时无法查看此主页，好友关系或查看权限可能已发生变化。",
    en: "This profile cannot be shown right now — the friendship or your access may have changed.",
  },
  "friends.errorNetwork": {
    "zh-CN": "连接中断，暂时无法读取好友资料。恢复网络后可刷新重试。",
    en: "Connection lost, so the profile could not be loaded. Refresh once you are back online.",
  },
  "friends.errorGeneric": {
    "zh-CN": "暂时无法读取好友主页，请稍后刷新重试。",
    en: "The profile could not be loaded. Try refreshing in a moment.",
  },
  "friends.stale": { "zh-CN": "连接中断，好友状态待更新。", en: "Connection lost — statuses may be out of date." },
  "friends.blockedTitle": { "zh-CN": "已屏蔽 · {count} 人", en: "Blocked · {count}" },
  "friends.confirmBlockTitle": { "zh-CN": "屏蔽此用户？", en: "Block this user?" },
  "friends.confirmBlockBody": {
    "zh-CN": "{name} 将无法继续查看你的在线状态、游玩状态和公开游戏库。",
    en: "{name} will no longer see your online status, activity or shared library.",
  },
  "friends.confirmRemoveTitle": { "zh-CN": "删除好友？", en: "Remove this friend?" },
  "friends.confirmSendTitle": { "zh-CN": "发送好友申请？", en: "Send a friend request?" },
  "friends.confirmSendBody": {
    "zh-CN": "确认向 @{username}（{nickname}）发送好友申请？",
    en: "Send a friend request to @{username} ({nickname})?",
  },
  "friends.sendRequest": { "zh-CN": "发送申请", en: "Send request" },
  "friends.profileUnavailable": { "zh-CN": "好友主页暂时不可用", en: "This profile is unavailable" },
  "friends.discoverTitle": { "zh-CN": "认识更多同好", en: "Find more people" },
  "friends.discoverDescription": {
    "zh-CN": "从一个用户名，或一串好友码开始。",
    en: "Start with a username, or a friend code.",
  },
  "friends.myFriendsTitle": { "zh-CN": "我的好友", en: "My friends" },
  "friends.refresh": { "zh-CN": "刷新", en: "Refresh" },
  "friends.loading": { "zh-CN": "正在读取好友配置…", en: "Loading friends…" },
  "friends.noMatch": { "zh-CN": "没有符合条件的好友。", en: "No friends match that filter." },
  "friends.onlineOnly": { "zh-CN": "仅看在线", en: "Online only" },
  "friends.searchFriend": { "zh-CN": "搜索好友", en: "Search friends" },
  "friends.friendSearchPlaceholder": { "zh-CN": "搜索昵称或用户名", en: "Search by name or username" },
  "friends.pendingCount": { "zh-CN": "{count} 条待处理", en: "{count} pending" },
  "friends.playing": { "zh-CN": "正在游玩", en: "Playing" },
  "friends.playedThisSession": {
    "zh-CN": "本次已玩 {time}",
    en: "{time} this session",
  },
  "friends.openLibrary": { "zh-CN": "走进 TA 的游戏库", en: "Browse their library" },
  "friends.manage": { "zh-CN": "管理好友 {name}", en: "Manage {name}" },
  "friends.viewProfileOf": { "zh-CN": "查看 {name} 的主页", en: "View {name}'s profile" },
  "friends.backToList": { "zh-CN": "返回好友列表", en: "Back to friends" },
  "friends.refreshProfile": { "zh-CN": "刷新主页", en: "Refresh" },
  "friends.updating": { "zh-CN": "更新中…", en: "Updating…" },
  "friends.refreshDone": { "zh-CN": "主页已刷新", en: "Profile refreshed" },
  "friends.refreshFailed": { "zh-CN": "刷新失败，页面仍显示上一次的结果。", en: "Refresh failed — this page still shows the previous result." },
  "friends.lastSync": { "zh-CN": "最后同步：{time}", en: "Last synced {time}" },
  "friends.notSynced": { "zh-CN": "尚未同步", en: "Not synced yet" },
  "friends.loadingProfile": { "zh-CN": "正在读取好友主页…", en: "Loading profile…" },
  "friends.loadingSession": { "zh-CN": "正在读取登录状态…", en: "Checking sign-in…" },
  "friends.noCurrentGame": { "zh-CN": "当前没有正在运行的作品。", en: "Nothing is running right now." },
  "friends.pageOf": {
    "zh-CN": "第 {page} / {total} 页",
    en: "Page {page} of {total}",
  },
  "friends.worksCount": {
    "zh-CN": "{label}共 {count} 部",
    en: "{label}: {count} games",
    enOne: "{label}: {count} game",
  },
  "friends.unrated": { "zh-CN": "未评分", en: "Not rated" },
  "friends.personalRating": { "zh-CN": "个人评分", en: "Your rating" },
  "friends.totalPlay": { "zh-CN": "累计游玩", en: "Total play time" },
  "friends.reportCover": { "zh-CN": "举报封面", en: "Report cover" },
  // 好友页的骨架：账号区、隐私开关、登录表单、各类同步状态提示。
  // 带变量的句子一律走占位符，不做字符串拼接，否则英文语序无法调整。
  "friends.join": { "zh-CN": "加入恋页好友", en: "Join KoiPage Friends" },
  "friends.navAria": { "zh-CN": "好友导航", en: "Friends sections" },
  "friends.sidebarTagline": {
    "zh-CN": "在这里遇见同好，分享下一段值得期待的故事。",
    en: "Meet people here who are waiting for the same next story.",
  },
  "friends.registerNote": {
    "zh-CN": "无需邀请码，每个公网 IP 累计最多注册 5 个账号，注销不会重置名额；提交后若连接中断，可先用原用户名和密码尝试登录。",
    en: "No invite code needed. Each public IP can create 5 accounts in total, and deleting one does not free the slot. If the connection drops mid-signup, try signing in with the same username and password.",
  },
  "friends.consentRequired": {
    "zh-CN": "请先阅读并同意本服务当前版本的协议、隐私政策和出境告知。",
    en: "Read and accept the current terms, privacy policy and cross-border notice first.",
  },
  "friends.registerSuccess": { "zh-CN": "注册成功，已登录。", en: "Account created — you are signed in." },
  "friends.loginSuccess": { "zh-CN": "已登录。", en: "Signed in." },
  "friends.processing": { "zh-CN": "处理中…", en: "Working…" },
  "friends.submitLogin": { "zh-CN": "登录", en: "Sign in" },
  "friends.submitRegister": { "zh-CN": "注册并登录", en: "Create account" },
  "friends.submitReset": { "zh-CN": "设置新密码并登录", en: "Set password and sign in" },
  "friends.usernameHint": {
    "zh-CN": "3–32 位字母、数字或下划线。",
    en: "3–32 letters, digits or underscores.",
  },
  "friends.passwordHint": {
    "zh-CN": "12–72 位英文字母、数字或符号，不支持中文和空格。",
    en: "12–72 characters, letters, digits or symbols — no spaces or non-Latin characters.",
  },
  "friends.passwordRuleTitle": {
    "zh-CN": "请输入 12–72 位英文字母、数字或符号，不支持中文和空格",
    en: "Use 12–72 letters, digits or symbols — no spaces or non-Latin characters",
  },
  "friends.actionsDone": { "zh-CN": "操作已完成。", en: "Done." },
  "friends.logoutDone": { "zh-CN": "已退出登录。", en: "Signed out." },
  "friends.privacySaved": {
    "zh-CN": "设置已保存在本机，云端同步状态见下方。",
    en: "Saved on this device — see the sync status below.",
  },
  "friends.avatarUpdated": { "zh-CN": "头像已更新。", en: "Avatar updated." },
  "friends.profileSaved": { "zh-CN": "个人资料已保存。", en: "Profile saved." },
  "friends.passwordUpdated": { "zh-CN": "密码已更新。", en: "Password updated." },
  "friends.alreadyFriends": { "zh-CN": "你们已经是好友了。", en: "You are already friends." },
  "friends.requestSent": {
    "zh-CN": "已向 @{username} 发送好友申请。",
    en: "Friend request sent to @{username}.",
  },
  "friends.reportDuplicate": {
    "zh-CN": "已存在相同举报，管理员会一并处理。",
    en: "The same report already exists; the moderators will handle them together.",
  },
  "friends.reportSubmitted": {
    "zh-CN": "举报已提交，处理结果会通过站内邮件通知你。",
    en: "Report submitted. You will get a site message once it is reviewed.",
  },
  "friends.profileSectionTitle": { "zh-CN": "我的资料", en: "My profile" },
  "friends.profileSectionDescription": {
    "zh-CN": "用你喜欢的方式，分享你的游戏生活。",
    en: "Share your gaming life the way you want to.",
  },
  "friends.shareGame": { "zh-CN": "向好友分享正在游玩的游戏", en: "Share what you are playing" },
  "friends.shareGameHint": {
    "zh-CN": "仅显示恋页启动并跟踪的作品；缩小到托盘后继续更新。",
    en: "Only games launched through KoiPage and tracked here. Keeps updating when minimised to the tray.",
  },
  "friends.shareLibrary": { "zh-CN": "向好友公开我的游戏库", en: "Share my library" },
  "friends.shareLibraryHint": {
    "zh-CN": "分享作品封面、游玩状态、个人评分与累计时长，离线时好友也能查看最后同步的收藏。",
    en: "Covers, play status, your rating and total time. Friends can still see the last synced collection while you are offline.",
  },
  "friends.shareHistory": { "zh-CN": "向好友分享最近游玩记录", en: "Share recent play history" },
  "friends.shareHistoryHint": {
    "zh-CN": "展示最近 7 天的游玩作品、开始/结束时间与时长。关闭后远端记录会被删除。",
    en: "Shows the last 7 days of games with start, end and duration. Turning it off deletes the remote records.",
  },
  "friends.invisibleHint": {
    "zh-CN": "好友只会看到你离线。上次在线时间和正在游玩的作品会隐藏，已公开的游戏库仍可查看。",
    en: "Friends see you as offline. Last-seen and the current game are hidden; a shared library stays visible.",
  },
  "friends.librarySyncedAt": {
    "zh-CN": "游戏库已同步：{time}",
    en: "Library synced {time}",
  },
  "friends.historySyncedAt": {
    "zh-CN": "游玩记录已同步：{time}",
    en: "Play history synced {time}",
  },
  "friends.libraryAwaitingSync": { "zh-CN": "游戏库等待首次同步。", en: "Library waiting for its first sync." },
  "friends.historyAwaitingSync": { "zh-CN": "游玩记录等待首次同步。", en: "Play history waiting for its first sync." },
  "friends.libraryPending": {
    "zh-CN": "游戏库设置正在同步，远端可能仍显示旧内容。",
    en: "Library settings are syncing; the remote copy may still show the old state.",
  },
  "friends.historyPending": {
    "zh-CN": "游玩记录设置正在同步，远端可能仍显示旧记录。",
    en: "History settings are syncing; the remote copy may still show the old records.",
  },
  "friends.librarySyncFailed": {
    "zh-CN": "游戏库同步失败，远端可能仍显示旧内容；恢复连接后会重试。",
    en: "Library sync failed; the remote copy may be stale. It will retry once the connection is back.",
  },
  "friends.historySyncFailed": {
    "zh-CN": "游玩记录同步失败，远端可能仍显示旧记录；恢复连接后会重试。",
    en: "History sync failed; the remote copy may be stale. It will retry once the connection is back.",
  },
  "friends.libraryOff": { "zh-CN": "游戏库分享已关闭，远端已撤回。", en: "Library sharing is off and the remote copy is withdrawn." },
  "friends.historyOff": { "zh-CN": "游玩记录分享已关闭，远端已撤回。", en: "History sharing is off and the remote copy is withdrawn." },
  "friends.libraryOffPending": { "zh-CN": "游戏库分享已关闭，远端状态待确认。", en: "Library sharing is off; the remote state is not confirmed yet." },
  "friends.historyOffPending": { "zh-CN": "游玩记录分享已关闭，远端状态待确认。", en: "History sharing is off; the remote state is not confirmed yet." },
  "friends.syncNote": {
    "zh-CN": "游戏库和游玩记录会在后台自动同步，无需手动操作。",
    en: "The library and play history sync in the background — nothing to do here.",
  },
  "friends.hiddenGamesSearch": { "zh-CN": "搜索要隐藏的作品", en: "Search games to hide" },
  "friends.hiddenGamesPlaceholder": { "zh-CN": "搜索作品", en: "Search games" },
  "friends.hiddenGamesTruncated": {
    "zh-CN": "仅显示前 200 部，请继续输入名称缩小范围。",
    en: "Showing the first 200. Type more of the title to narrow it down.",
  },
  "friends.hiddenGamesEmpty": { "zh-CN": "游戏库中的作品会显示在这里。", en: "Games from your library show up here." },
  "friends.hiddenGamesNote": {
    "zh-CN": "隐藏的作品会从正在游玩、公开游戏库和最近游玩记录中排除。同步完成后，远端已有的相关记录也会撤回。每次重新登录默认关闭作品分享。网络中断后，好友看到的在线状态会在超时后失效。",
    en: "Hidden games drop out of your current game, shared library and recent history. Once synced, matching remote records are withdrawn too. Sharing starts off on every sign-in, and a dropped connection makes your online status expire.",
  },
  "friends.requestsDescription": {
    "zh-CN": "收到的申请统一显示在这里，处理后会立即更新好友列表。",
    en: "Requests arrive here, and the friend list updates the moment you act on one.",
  },
  "friends.incomingRequest": {
    "zh-CN": "想添加你为好友",
    en: "wants to add you",
  },
  "friends.outgoingRequest": {
    "zh-CN": "已向 {name} 发送申请，等待对方处理",
    en: "Request sent to {name} — waiting for them",
  },
  "friends.connectionLostTitle": { "zh-CN": "未连接至服务器，正在重试…", en: "Not connected — retrying…" },
  "friends.connectionLostHint": {
    "zh-CN": "登录状态已保留，恢复网络后会自动重连；下方显示的是上次同步的数据。",
    en: "You stay signed in and reconnect automatically. What you see below is the last synced data.",
  },
  "friends.refreshConnection": { "zh-CN": "刷新连接状态", en: "Check connection" },
  "friends.deletionPending": {
    "zh-CN": "账号注销结果待确认，好友同步已暂停。",
    en: "Account deletion is awaiting confirmation; friend sync is paused.",
  },
  "friends.deletionPendingAction": { "zh-CN": "前往确认注销结果", en: "Review the deletion" },
  "friends.libraryErrorShared": {
    "zh-CN": "游戏库尚未同步成功。好友暂时可能看到上次同步的收藏。恢复连接后会重试。",
    en: "The library has not synced yet. Friends may still see the last synced collection. It retries when the connection returns.",
  },
  "friends.libraryErrorHidden": {
    "zh-CN": "游戏库尚未同步成功。关闭或隐藏操作尚待同步，远端收藏可能仍可见。恢复连接后会重试。",
    en: "The library has not synced yet. Your hide or opt-out has not reached the server, so the remote collection may still be visible. It retries when the connection returns.",
  },
  "friends.libraryErrorAnonymous": {
    "zh-CN": "游戏库同步或撤回尚未完成，远端收藏可能仍可见。请恢复网络并重新登录，确认同步结果。",
    en: "The library sync or withdrawal did not finish, so the remote collection may still be visible. Reconnect and sign in again to confirm.",
  },
  "friends.historyErrorAnonymous": {
    "zh-CN": "游玩记录尚未撤回，远端记录可能仍可见。请恢复网络并重新登录，确认同步结果。",
    en: "The play history was not withdrawn, so the remote records may still be visible. Reconnect and sign in again to confirm.",
  },
  "friends.friendCount": { "zh-CN": "{count} 位好友", en: "{count} friends", enOne: "{count} friend" },
  "friends.onlineCount": { "zh-CN": "{count} 位在线", en: "{count} online", enOne: "{count} online" },
  "friends.statusStale": { "zh-CN": "状态待更新", en: "Status pending" },
  "friends.listUnavailable": {
    "zh-CN": "暂时无法获取好友列表，请检查连接后刷新。",
    en: "The friend list is unavailable. Check the connection and refresh.",
  },
  "friends.listLoading": { "zh-CN": "正在获取好友列表…", en: "Loading friends…" },
  "friends.firstFriend": { "zh-CN": "寻找第一位好友", en: "Find your first friend" },
  "friends.unreadMail": { "zh-CN": "{count} 封未读邮件", en: "{count} unread", enOne: "{count} unread" },
  "friends.pendingRequestsAria": { "zh-CN": "{count} 条好友申请", en: "{count} friend requests", enOne: "{count} friend request" },
  "friends.currentAvatar": {
    "zh-CN": "当前头像：{name} · {work}。点击上方“更换头像”可挑选其他角色。",
    en: "Current avatar: {name} from {work}. Use “Change avatar” above to pick another character.",
  },
  "friends.relationFriend": { "zh-CN": "已是好友", en: "Friends" },
  "friends.relationIncoming": { "zh-CN": "待你处理申请", en: "Wants to add you" },
  "friends.relationOutgoing": { "zh-CN": "已发送申请", en: "Request sent" },
  "friends.relationNone": { "zh-CN": "可添加", en: "Can add" },
  "friends.handleRequest": { "zh-CN": "处理申请", en: "Review" },
  "friends.searching": { "zh-CN": "搜索中…", en: "Searching…" },

  // ── Tools ─────────────────────────────────────────────────────────────────
  "tools.title": { "zh-CN": "实用工具", en: "Tools" },
  "tools.description": {
    "zh-CN": "解压、下载、转区、翻译与窗口缩放。",
    en: "Unpack, download, switch locale, translate, and scale.",
  },
  "tools.unzip": { "zh-CN": "游戏解压", en: "Unpack" },
  "tools.unzipDescription": {
    "zh-CN": "拖入压缩包解压并导入。成功后原压缩包移入回收站。",
    en: "Drop an archive to unpack and import. The original goes to the recycle bin on success.",
  },
  "tools.download": { "zh-CN": "多线程下载", en: "Multi-threaded download" },
  "tools.downloadDescription": {
    "zh-CN": "输入直连下载网址，选择保存位置并发起分段下载。",
    en: "Paste a direct link, pick a folder, and download in segments.",
  },
  "tools.localeEmulator": { "zh-CN": "转区启动", en: "Locale launch" },
  "tools.localeDescription": {
    "zh-CN": "使用 Locale Emulator 以日语区域启动游戏。",
    en: "Start a game under a Japanese system locale via Locale Emulator.",
  },
  "tools.translate": { "zh-CN": "游戏翻译", en: "Translation" },
  "tools.translateDescription": {
    "zh-CN": "使用 LunaTranslator 提取并翻译游戏文本。",
    en: "Extract and translate game text with LunaTranslator.",
  },
  "tools.windowScale": { "zh-CN": "窗口缩放", en: "Window scaling" },
  "tools.windowScaleDescription": {
    "zh-CN": "使用 Magpie 放大游戏窗口。",
    en: "Upscale the game window with Magpie.",
  },
  "tools.running": { "zh-CN": "运行中", en: "Running" },
  "tools.idle": { "zh-CN": "已就绪 · 未运行", en: "Ready · not running" },
  "tools.unavailable": { "zh-CN": "暂不可用", en: "Unavailable" },
  "tools.preparing": { "zh-CN": "正在准备组件…", en: "Preparing…" },
  "tools.featureIntro": { "zh-CN": "功能介绍", en: "About this tool" },
  "tools.extracted": {
    "zh-CN": "已解压 {count} 个文件夹：{names}",
    en: "Unpacked {count} folders: {names}",
    enOne: "Unpacked {count} folder: {names}",
  },
  "tools.extractedHint": {
    "zh-CN": "原压缩包已移入回收站，需要恢复原文件时请到回收站还原。",
    en: "The original archives are in the recycle bin; restore them from there if you need them back.",
  },
  "tools.scanImported": {
    "zh-CN": "扫描解压出的启动文件并导入",
    en: "Scan the unpacked folders and import",
  },
  "tools.lunaTitle": { "zh-CN": "内置 LunaTranslator", en: "Bundled LunaTranslator" },
  "tools.lunaDescription": {
    "zh-CN": "无需另行下载。支持 HOOK 文本提取、OCR、翻译接口与语言学习；提取方式、游戏绑定和翻译设置在 Luna 中管理。",
    en: "Nothing extra to download. Supports hook-based extraction, OCR, translation backends and language study; extraction mode, game binding and translation settings live inside Luna.",
  },
  "tools.lunaOfflineHint": {
    "zh-CN": "内置程序可离线启动；在线翻译接口需要联网，离线翻译需在 Luna 中配置本地引擎。",
    en: "The bundled build starts offline; online translators need a connection, and offline translation needs a local engine configured inside Luna.",
  },
  "tools.lunaPath": { "zh-CN": "程序位置：{path}", en: "Installed at {path}" },
  "tools.lunaLaunch": { "zh-CN": "启动 Luna", en: "Start Luna" },
  "tools.lunaLaunched": { "zh-CN": "Luna 已运行", en: "Luna is running" },
  "tools.lunaQuit": { "zh-CN": "退出 Luna", en: "Quit Luna" },
  "tools.lunaOpenDir": { "zh-CN": "打开程序目录", en: "Open folder" },
  "tools.lunaRecheck": { "zh-CN": "重新检查", en: "Check again" },
  "tools.lunaGuide": { "zh-CN": "使用教程 ↗", en: "Guide ↗" },
  "tools.lunaAutostart": { "zh-CN": "随游戏启动", en: "Start with games" },
  "tools.lunaAutostartHint": {
    "zh-CN": "启动游戏时一并打开 Luna；开启后，仍需在 Luna 中配置文本提取与翻译。",
    en: "Opens Luna alongside the game. Extraction and translation are still configured inside Luna.",
  },
  "tools.lunaFooter": {
    "zh-CN": "由 HIllya51 与 LunaTranslator 贡献者维护，按 GPLv3 分发；保留原始程序、第三方许可与对应版本源码。已有配置和 Luna 自更新文件会保留。",
    en: "Maintained by HIllya51 and the LunaTranslator contributors under GPLv3; the original binary, third-party licences and matching source are kept. Existing configs and Luna's own updates are preserved.",
  },
  "tools.lunaProject": { "zh-CN": "作者项目 ↗", en: "Upstream project ↗" },
  "tools.lunaDocs": { "zh-CN": "官方下载与帮助 ↗", en: "Downloads & docs ↗" },
  "tools.lunaLicense": { "zh-CN": "查看许可", en: "View licence" },
  "tools.lunaSource": { "zh-CN": "对应版本源码", en: "Matching source" },

  // ── Player ────────────────────────────────────────────────────────────────
  "player.title": { "zh-CN": "播放器", en: "Player" },
  "player.description": { "zh-CN": "播放宣传片与原声带。", en: "Trailers and soundtracks." },
  "player.empty": {
    "zh-CN": "游戏库里还没有游戏。",
    en: "There are no games in your library yet.",
  },
  "player.openLibrary": { "zh-CN": "打开游戏库", en: "Open the library" },
  "player.play": { "zh-CN": "播放", en: "Play" },
  "player.pause": { "zh-CN": "暂停", en: "Pause" },
  "player.next": { "zh-CN": "下一首", en: "Next" },
  "player.previous": { "zh-CN": "上一首", en: "Previous" },
  "player.repeat": { "zh-CN": "循环", en: "Repeat" },
  "player.shuffle": { "zh-CN": "随机播放", en: "Shuffle" },
  "player.volume": { "zh-CN": "音量", en: "Volume" },
  "player.lyrics": { "zh-CN": "歌词", en: "Lyrics" },
  "player.library": { "zh-CN": "游戏", en: "Games" },
  "player.searchPlaceholder": { "zh-CN": "搜索游戏", en: "Search games" },
  "player.selectGame": { "zh-CN": "选择游戏", en: "Choose a game" },
  "player.loading": { "zh-CN": "正在读取游戏库…", en: "Loading the library…" },
  "player.noMatch": { "zh-CN": "没有找到此游戏。", en: "No game matched." },
  "player.showMore": { "zh-CN": "显示更多游戏", en: "Show more games" },

  // ── Home ──────────────────────────────────────────────────────────────────
  "home.title": { "zh-CN": "首页", en: "Home" },
  "home.subtitle": {
    "zh-CN": "共 {games} 部游戏 · 收藏 {favorites} 部 · 累计 {playTime}",
    en: "{games} games · {favorites} favourites · {playTime} played",
  },
  "home.quickImport": { "zh-CN": "快速入库", en: "Quick import" },
  "home.quickImportHint": {
    "zh-CN": "也可把游戏文件夹或启动程序直接拖到首页",
    en: "You can also drop a game folder or launcher straight onto this page",
  },
  "home.customize": { "zh-CN": "自定义首页", en: "Customise" },
  "home.customizeHint": { "zh-CN": "选择要显示的卡片", en: "Choose which cards to show" },
  "home.random": { "zh-CN": "随机选一款", en: "Pick at random" },
  "home.presets": { "zh-CN": "常用筛选", en: "Saved filters" },
  "home.dropTitle": { "zh-CN": "松开以快速入库", en: "Drop to import" },
  "home.dropDescription": {
    "zh-CN": "支持游戏文件夹和启动程序",
    en: "Game folders and launchers both work",
  },
  "home.loadFailed": {
    "zh-CN": "首页载入失败：{error}。请点击刷新重试。",
    en: "Home failed to load: {error}. Try refreshing.",
  },
  "home.emptyTitle": { "zh-CN": "从第一部游戏开始", en: "Start with your first game" },
  "home.emptyDescription": {
    "zh-CN": "添加游戏后，这里会展示上次游玩的作品、大封面和游玩记录。",
    en: "Once you add a game, this page shows your last session, its cover and your play history.",
  },
  "home.emptyAction": { "zh-CN": "前往游戏库添加游戏 →", en: "Add a game in the library →" },
  "home.overview": { "zh-CN": "游玩概览", en: "At a glance" },
  "home.statTotal": { "zh-CN": "累计游玩", en: "Total play time" },
  "home.statTotalHint": { "zh-CN": "所有游戏的累计时长", en: "Across every game" },
  "home.statPlaying": { "zh-CN": "游玩中", en: "Playing" },
  "home.statPlayingHint": { "zh-CN": "正在追的故事", en: "Stories in progress" },
  "home.statCompleted": { "zh-CN": "已通关", en: "Completed" },
  "home.statCompletedHint": { "zh-CN": "占游戏库的 {percent}%", en: "{percent}% of the library" },
  "home.statUpNext": { "zh-CN": "待开始", en: "Up next" },
  "home.statUpNextHint": { "zh-CN": "想玩与尚未游玩的作品", en: "Wishlisted and unplayed" },
  "home.viewStatGames": { "zh-CN": "查看{label}游戏", en: "View {label} games" },
  "home.continueStory": { "zh-CN": "继续上次的故事", en: "Continue where you left off" },
  "home.startHere": { "zh-CN": "从这里开始", en: "Start here" },
  "home.nextStory": { "zh-CN": "下一段故事", en: "Up next" },
  "home.unknownDeveloper": { "zh-CN": "未知开发商", en: "Unknown developer" },
  "home.noDescription": {
    "zh-CN": "打开游戏详情，看看这段故事。",
    en: "Open the game to read what it is about.",
  },
  "home.rating": { "zh-CN": "评分 {rating}", en: "Rated {rating}" },
  "home.play": { "zh-CN": "启动游戏", en: "Launch" },
  "home.continuePlay": { "zh-CN": "继续游玩", en: "Continue" },
  "home.launching": { "zh-CN": "启动中…", en: "Launching…" },
  "home.running": { "zh-CN": "运行中", en: "Running" },
  "home.details": { "zh-CN": "查看详情", en: "Details" },
  "home.lastPlayed": { "zh-CN": "上次游玩 {time}", en: "Last played {time}" },
  "home.totalPlayed": { "zh-CN": "累计 {time}", en: "{time} total" },
  "home.neverPlayed": { "zh-CN": "尚未游玩", en: "Never played" },
  "home.waitingTitle": { "zh-CN": "等待开启的故事", en: "Waiting to be played" },
  "home.waitingEmpty": {
    "zh-CN": "待玩清单已清空，继续享受正在游玩的故事吧。",
    en: "Nothing queued up — enjoy whatever you are playing.",
  },
  "home.favoriteMark": { "zh-CN": "★ 已收藏 · ", en: "★ Favourite · " },
  "home.progressTitle": { "zh-CN": "游戏库进度", en: "Library progress" },
  "home.progressDetail": {
    "zh-CN": "已通关 {completed} / {total} 部",
    en: "{completed} of {total} completed",
  },
  "home.allHidden": { "zh-CN": "首页卡片已全部隐藏", en: "Every home card is hidden" },
  "home.chooseCards": { "zh-CN": "选择要显示的卡片", en: "Choose cards to show" },
  "home.dialogTitle": { "zh-CN": "自定义首页", en: "Customise home" },
  "home.dialogDescription": {
    "zh-CN": "勾选要显示的卡片，改动会立即生效。",
    en: "Tick the cards you want. Changes apply immediately.",
  },
  "home.restoreDefaults": { "zh-CN": "恢复默认", en: "Restore defaults" },
  "home.prefError": {
    "zh-CN": "无法保存本机偏好，这次打开期间仍会应用。",
    en: "This preference could not be saved; it still applies until you close the app.",
  },
  "home.selectorAria": { "zh-CN": "选择首页游戏", en: "Choose a game for the home page" },
  "home.selectorDescription": {
    "zh-CN": "滚轮可循环切换游戏，点击封面也可切换，拖动可横向浏览。",
    en: "Scroll to cycle through games, click a cover, or drag sideways to browse.",
  },
  "home.heroAria": { "zh-CN": "首页游戏切换", en: "Home game carousel" },
  "home.loadingAria": { "zh-CN": "正在载入首页", en: "Loading the home page" },
  "home.noCover": { "zh-CN": "暂无封面", en: "No cover" },
  "home.loading": { "zh-CN": "正在读取游戏库…", en: "Loading your library…" },
  "home.countGames": { "zh-CN": "{count} 部", en: "{count} games", enOne: "{count} game" },
  "home.filtersAria": { "zh-CN": "常用筛选", en: "Saved filters" },
  "home.detailsHint": { "zh-CN": "打开游戏详情，看看这段故事。", en: "Open the game page to read more about it." },
  "home.emptyPrompt": {
    "zh-CN": "添加游戏后，这里会展示上次游玩的作品、大封面和游玩记录。",
    en: "Once you add a game, this page shows what you played last, its cover art and your play history.",
  },
  "home.cardHero": { "zh-CN": "游戏大封面", en: "Featured game" },
  "home.cardFilters": { "zh-CN": "常用筛选", en: "Saved filters" },
  "home.cardTotal": { "zh-CN": "累计游玩", en: "Total play time" },
  "home.cardPlaying": { "zh-CN": "游玩中", en: "Playing" },
  "home.cardCompleted": { "zh-CN": "已通关", en: "Completed" },
  "home.cardUpNext": { "zh-CN": "待开始", en: "Up next" },
  "home.cardRecent": { "zh-CN": "最近游玩记录", en: "Recent sessions" },
  "home.cardStatistics": { "zh-CN": "游玩时长与回顾", en: "Play time & recap" },
  "home.cardFriends": { "zh-CN": "好友同好", en: "Friends" },
  "home.cardBirthdays": { "zh-CN": "角色生日", en: "Character birthdays" },
  "home.cardWaiting": { "zh-CN": "等待开启的故事", en: "Waiting to be played" },
  "home.cardProgress": { "zh-CN": "游戏库进度", en: "Library progress" },

  // ── UI component defaults ─────────────────────────────────────────────────
  "ui.searchLabel": { "zh-CN": "搜索{label}", en: "Search {label}" },
  "ui.selectedCount": { "zh-CN": "已选 {count} 项", en: "{count} selected", enOne: "{count} selected" },
  "ui.selectedOne": { "zh-CN": "已选 1 项", en: "1 selected" },
  "ui.noMatch": { "zh-CN": "没有匹配的选项", en: "No matching options" },
  "ui.noOptions": { "zh-CN": "暂无可选项", en: "No options available" },
  "ui.chooseFile": { "zh-CN": "选择文件", en: "Choose file" },
  "ui.chooseFolder": { "zh-CN": "选择文件夹", en: "Choose folder" },
  "ui.chooseFileTitle": { "zh-CN": "选择{label}文件", en: "Choose a {label} file" },
  "ui.chooseFolderTitle": { "zh-CN": "选择{label}文件夹", en: "Choose a {label} folder" },
  "ui.fileFilter": { "zh-CN": "可执行文件或启动脚本", en: "Executables and launch scripts" },
  "ui.closeDialog": { "zh-CN": "关闭对话框", en: "Close dialog" },
  "ui.backToTop": { "zh-CN": "回到顶部", en: "Back to top" },
  "ui.tabsLabel": { "zh-CN": "内容分区", en: "Sections" },
  "ui.errorTitle": { "zh-CN": "{label}出错了", en: "{label} failed to render" },
  "ui.errorPage": { "zh-CN": "这个页面", en: "This page" },
  "ui.errorDescription": {
    "zh-CN": "界面没有渲染出来，但其它页面仍然可用。可以先重试；如果一直失败，重新载入应用。",
    en: "This part of the interface did not render, but the rest of the app still works. Try again, or reload the app if it keeps happening.",
  },
  "ui.reload": { "zh-CN": "重新载入", en: "Reload" },
  "ui.coverLoading": { "zh-CN": "载入封面…", en: "Loading cover…" },
  "ui.coverNone": { "zh-CN": "无封面", en: "No cover" },
  "ui.coverSettingsFailed": { "zh-CN": "封面设置读取失败", en: "Could not read the cover setting" },

  // ── Errors, empty states, confirmations ───────────────────────────────────
  "error.generic": { "zh-CN": "出了点问题，请稍后重试。", en: "Something went wrong. Try again in a moment." },
  "error.network": { "zh-CN": "网络连接中断，请检查网络后重试。", en: "The connection dropped. Check your network and try again." },
  "error.notFound": { "zh-CN": "没有找到这条内容，它可能已被删除。", en: "That item could not be found; it may have been deleted." },
  "error.permission": { "zh-CN": "没有权限执行这个操作。", en: "You do not have permission to do that." },

  "empty.noResults": { "zh-CN": "没有找到匹配的结果。", en: "No results matched." },
  "empty.noData": { "zh-CN": "还没有任何内容。", en: "Nothing here yet." },
  "empty.firstUse": {
    "zh-CN": "这里还是空的，先添加一些内容吧。",
    en: "This is empty for now — add something to get started.",
  },

  "confirm.delete": { "zh-CN": "确定删除？", en: "Delete this?" },
  "confirm.discardChanges": {
    "zh-CN": "放弃未保存的修改？",
    en: "Discard unsaved changes?",
  },
  "confirm.overwrite": { "zh-CN": "覆盖已有文件？", en: "Overwrite the existing file?" },
  "confirm.leave": { "zh-CN": "确定离开此页？", en: "Leave this page?" },

  // ── Settings fragments ────────────────────────────────────────────────────
  "settings.language.title": { "zh-CN": "语言", en: "Language" },
  "settings.language.description": {
    "zh-CN": "界面语言。部分页面仍在逐步翻译中，未翻译的内容会保持中文。",
    en: "Interface language. Some pages are still being translated, and anything not translated yet stays in Chinese.",
  },
  "settings.language.coverage": {
    "zh-CN": "当前已翻译 {translated} / 约 {total} 条界面文案（约 {percent}%）",
    en: "{translated} of about {total} interface strings translated ({percent}%)",
  },
  "settings.language.coverageHint": {
    "zh-CN": "未覆盖的部分仍显示中文；随着页面逐步接入，这个数字会继续上升。",
    en: "Anything not covered yet still appears in Chinese; the number rises as pages are wired up.",
  },
};
