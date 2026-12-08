export interface CharacterAvatar {id:number;name:string;work:string;studio:string;src:string}

const DEFAULT_AVATAR:CharacterAvatar={id:0,name:'古河渚',work:'CLANNAD',studio:'键社',src:'/friends/avatars/nagisa-furukawa.png'};

/** Stable server IDs; reordering the picker must not renumber saved accounts. */
export const CHARACTER_AVATARS:readonly CharacterAvatar[]=[
  {id:18,name:'夏目圭',work:'樱之诗',studio:'枕社',src:'/friends/avatars/kei-natsume.png'},
  {id:23,name:'御樱禀',work:'樱之诗',studio:'枕社',src:'/friends/avatars/rin-misakura.png'},
  {id:24,name:'本间心铃',work:'樱之刻',studio:'枕社',src:'/friends/avatars/misuzu-honma.png'},
  {id:25,name:'鸟谷真琴',work:'樱之诗',studio:'枕社',src:'/friends/avatars/makoto-toritani.png'},
  {id:19,name:'乾纱凪（Sana）',work:'纯白交响曲',studio:'调色板社',src:'/friends/avatars/sana-inui.png'},
  {id:20,name:'天羽美羽',work:'纯白交响曲',studio:'调色板社',src:'/friends/avatars/miu-amaha.png'},
  {id:26,name:'九条都',work:'9-nine-',studio:'调色板社',src:'/friends/avatars/miyako-kujo.png'},
  {id:27,name:'新海天',work:'9-nine-',studio:'调色板社',src:'/friends/avatars/sora-niimi.png'},
  {id:28,name:'香坂春风',work:'9-nine-',studio:'调色板社',src:'/friends/avatars/haruka-kosaka.png'},
  {id:29,name:'结城希亚',work:'9-nine-',studio:'调色板社',src:'/friends/avatars/noa-yuki.png'},
  {id:21,name:'黑姬结灯',work:'甜蜜女友2',studio:'海豹社',src:'/friends/avatars/yuuhi-kurohime.png'},
  {id:36,name:'冰见山玲',work:'甜蜜女友2',studio:'海豹社',src:'/friends/avatars/rei-himiyama.png'},
  {id:37,name:'茑町千岁',work:'甜蜜女友2',studio:'海豹社',src:'/friends/avatars/chitose-tsutamachi.png'},
  {id:22,name:'地狱谷咲来',work:'甜蜜女友2+',studio:'海豹社',src:'/friends/avatars/sara-jigokudani.png'},
  DEFAULT_AVATAR,
  {id:1,name:'坂上智代',work:'CLANNAD',studio:'键社',src:'/friends/avatars/tomoyo-sakagami.png'},
  {id:2,name:'神尾观铃',work:'AIR',studio:'键社',src:'/friends/avatars/misuzu-kamio.png'},
  {id:3,name:'月宫亚由',work:'Kanon',studio:'键社',src:'/friends/avatars/ayu-tsukimiya.png'},
  {id:4,name:'能美库特莉亚芙卡',work:'Little Busters!',studio:'键社',src:'/friends/avatars/kudryavka-noumi.png'},
  {id:5,name:'鸣濑白羽',work:'Summer Pockets',studio:'键社',src:'/friends/avatars/shiroha-naruse.png'},
  {id:6,name:'久岛鸥',work:'Summer Pockets',studio:'键社',src:'/friends/avatars/kamome-kushima.png'},
  {id:7,name:'丛雨',work:'千恋万花',studio:'柚子社',src:'/friends/avatars/murasame.png'},
  {id:8,name:'朝武芳乃',work:'千恋万花',studio:'柚子社',src:'/friends/avatars/yoshino-tomotake.png'},
  {id:9,name:'绫地宁宁',work:'魔女的夜宴',studio:'柚子社',src:'/friends/avatars/nene-ayachi.png'},
  {id:10,name:'三司绫濑',work:'RIDDLE JOKER',studio:'柚子社',src:'/friends/avatars/ayase-mitsukasa.png'},
  {id:11,name:'冬马和纱',work:'WHITE ALBUM2',studio:'叶社',src:'/friends/avatars/kazusa-touma.png'},
  {id:12,name:'小木曾雪菜',work:'WHITE ALBUM2',studio:'叶社',src:'/friends/avatars/setsuna-ogiso.png'},
  {id:13,name:'Saber',work:'Fate/stay night',studio:'型月社',src:'/friends/avatars/saber.png'},
  {id:14,name:'远坂凛',work:'Fate/stay night',studio:'型月社',src:'/friends/avatars/rin-tohsaka.png'},
  {id:15,name:'牧濑红莉栖',work:'STEINS;GATE',studio:'五拍社／硝基社',src:'/friends/avatars/kurisu-makise.png'},
  {id:16,name:'水无月萤',work:'天津罪',studio:'紫社',src:'/friends/avatars/hotaru-minazuki.png'},
  {id:33,name:'恋冢爱',work:'天津罪',studio:'紫社',src:'/friends/avatars/mana-koizuka.png'},
  {id:34,name:'内藤舞亚',work:'幸福噩梦',studio:'紫社',src:'/friends/avatars/maia-naito.png'},
  {id:35,name:'克洛',work:'克洛的时钟',studio:'紫社',src:'/friends/avatars/kuro-chrono.png'},
  {id:17,name:'和泉妃爱',work:'灵感满溢的甜蜜创想',studio:'窗社',src:'/friends/avatars/hiyori-izumi.png'},
  {id:30,name:'锦亚澄',work:'灵感满溢的甜蜜创想',studio:'窗社',src:'/friends/avatars/asumi-nishiki.png'},
  {id:31,name:'常磐华乃',work:'灵感满溢的甜蜜创想',studio:'窗社',src:'/friends/avatars/kano-tokiwa.png'},
  {id:32,name:'龙闲天梨',work:'灵感满溢的甜蜜创想',studio:'窗社',src:'/friends/avatars/ameri-ryukan.png'},
];

export const avatarPreset=(id:number):CharacterAvatar=>CHARACTER_AVATARS.find(item=>item.id===id)??DEFAULT_AVATAR;

const groups=new Map<string,CharacterAvatar[]>();
for(const avatar of CHARACTER_AVATARS){
  const group=groups.get(avatar.studio);
  if(group)group.push(avatar);
  else groups.set(avatar.studio,[avatar]);
}
export const AVATAR_GROUPS=[...groups];
