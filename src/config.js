export const VERSION = '10.3.0';

export const FULL_RESTRICTIONS = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
  can_react_to_messages: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_manage_topics: false,
  can_edit_tag: false,
};

export const NORMAL_PERMISSIONS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_react_to_messages: true,
  can_change_info: false,
  can_invite_users: true,
  can_pin_messages: false,
  can_manage_topics: false,
  can_edit_tag: false,
};

export const DEFAULT_BIO_RULES = [
  { id: 'bio_1', terms: ['双向号'], weight: 35 },
  { id: 'bio_2', terms: ['约课号'], weight: 35 },
  { id: 'bio_3', terms: ['可上门'], weight: 30 },
  { id: 'bio_4', terms: ['上门服务'], weight: 30 },
  { id: 'bio_5', terms: ['兼职上门'], weight: 40 },
  { id: 'bio_6', terms: ['同城可约'], weight: 35 },
  { id: 'bio_7', terms: ['相册', '@'], weight: 15 },
  { id: 'bio_8', terms: ['约课', '@'], weight: 20 },
  { id: 'bio_9', terms: ['备用号', '@'], weight: 20 },
];

export const DEFAULT_SPAM_RULES = [
  { id: 'msg_1', terms: ['双向号'], weight: 40 },
  { id: 'msg_2', terms: ['约课号'], weight: 40 },
  { id: 'msg_3', terms: ['可上门'], weight: 35 },
];

export const DEFAULT_CONFIG = {
  bot_username: '',
  captcha_mode: 'off',
  captcha_enabled: '',
  captcha_provider: 'geetest',
  geetest_enabled: 'false',
  enable_qa: 'true',

  bio_rules: JSON.stringify(DEFAULT_BIO_RULES),
  spam_rules: JSON.stringify(DEFAULT_SPAM_RULES),
  bio_block_score: '80',
  bio_review_score: '30',
  watch_hours: '24',
  watch_block_links: 'true',
  verified_ttl_days: '7',
  whitelist_only: 'false',
  whitelist: '',
  geetest_id: '',
  geetest_key: '',
  turnstile_site_key: '',
  turnstile_secret_key: '',
  recaptcha_site_key: '',
  recaptcha_secret_key: '',
};

export const CAPTCHA_PROVIDERS = {
  geetest: { label: '极验 4', shortLabel: '极验 4', publicField: 'geetest_id', secretField: 'geetest_key', publicLabel: 'captcha_id', secretLabel: 'captcha_key' },
  turnstile: { label: 'Cloudflare Turnstile', shortLabel: 'CF Turnstile', publicField: 'turnstile_site_key', secretField: 'turnstile_secret_key', publicLabel: 'Site Key', secretLabel: 'Secret Key' },
  recaptcha: { label: 'Google reCAPTCHA v2', shortLabel: 'Google v2', publicField: 'recaptcha_site_key', secretField: 'recaptcha_secret_key', publicLabel: 'Site Key', secretLabel: 'Secret Key' },
};

export function providerKeys(settings, providerId = settings.captchaProvider) {
  const meta = CAPTCHA_PROVIDERS[providerId] || CAPTCHA_PROVIDERS.geetest;
  return {
    ...meta,
    id: providerId,
    publicKey: String(settings[meta.publicField] || ''),
    secretKey: String(settings[meta.secretField] || ''),
  };
}

export const BUILTIN_SEED_VERSION = '2';
export const BUILTIN_QUESTION_TARGET = 50;

// 前 30 道为数字简答（含前 20 道原内置题，便于已部署数据库无重复补齐），后 20 道为单选题。
export const BUILTIN_QUESTIONS = [
  { q: '3+4=?', a: '7' },
  { q: '8-5=?', a: '3' },
  { q: '2×6=?', a: '12' },
  { q: '9+8=?', a: '17' },
  { q: '20÷4=?', a: '5' },
  { q: '7+6=?', a: '13' },
  { q: '15-7=?', a: '8' },
  { q: '4×5=?', a: '20' },
  { q: '36÷6=?', a: '6' },
  { q: '11+9=?', a: '20' },
  { q: '18-9=?', a: '9' },
  { q: '3×7=?', a: '21' },
  { q: '42÷7=?', a: '6' },
  { q: '12+15=?', a: '27' },
  { q: '25-8=?', a: '17' },
  { q: '5×8=?', a: '40' },
  { q: '63÷9=?', a: '7' },
  { q: '14+6=?', a: '20' },
  { q: '30-12=?', a: '18' },
  { q: '6×7=?', a: '42' },
  { q: '一个数加上 15 等于 32，这个数是多少？（只填数字）', a: '17' },
  { q: '7 的 8 倍减去 9 等于多少？（只填数字）', a: '47' },
  { q: '一本书有 96 页，小明每天读 12 页，几天可以读完？（只填数字）', a: '8' },
  { q: '25 的平方根是多少？（只填正整数）', a: '5' },
  { q: '鸡兔同笼共有 8 个头、22 条腿，兔子有多少只？（只填数字）', a: '5' },
  { q: '三个连续整数的和是 36，其中最大的数是多少？（只填数字）', a: '13' },
  { q: '12 和 18 的最大公因数是多少？（只填数字）', a: '6' },
  { q: '100 以内最大的质数是多少？（只填数字）', a: '97' },
  { q: '1 到 10 这十个整数里，一共有几个质数？（只填数字）', a: '4' },
  { q: '正方形边长为 7 厘米，它的周长是多少厘米？（只填数字）', a: '28' },
  { q: '中国的首都是哪座城市？', a: '北京', options: ['北京', '上海', '广州', '成都'] },
  { q: '太阳系中体积最大的行星是哪一颗？', a: '木星', options: ['木星', '土星', '地球', '火星'] },
  { q: '地球上面积最大的海洋是哪一个？', a: '太平洋', options: ['太平洋', '大西洋', '印度洋', '北冰洋'] },
  { q: '水的化学式是什么？', a: 'H2O', options: ['H2O', 'CO2', 'O2', 'NaCl'] },
  { q: '世界上陆地面积最大的国家是哪一个？', a: '俄罗斯', options: ['俄罗斯', '加拿大', '中国', '美国'] },
  { q: '《西游记》中孙悟空使用的武器是？', a: '如意金箍棒', options: ['如意金箍棒', '青龙偃月刀', '方天画戟', '丈八蛇矛'] },
  { q: '光在真空中的传播速度大约是每秒多少？', a: '30万公里', options: ['30万公里', '3万公里', '340米', '1500米'] },
  { q: '人体表面积最大的器官是？', a: '皮肤', options: ['皮肤', '肝脏', '心脏', '肺'] },
  { q: '下列哪个数是质数？', a: '11', options: ['4', '9', '11', '15'] },
  { q: '下列哪个国家位于亚洲？', a: '日本', options: ['巴西', '埃及', '日本', '法国'] },
  { q: '下列哪个数字能被 9 整除？', a: '18', options: ['12', '15', '18', '20'] },
  { q: '声音不能在下列哪种环境中传播？', a: '真空中', options: ['水中', '空气中', '钢铁中', '真空中'] },
  { q: '三角形的内角和是多少度？', a: '180°', options: ['90°', '180°', '270°', '360°'] },
  { q: '世界上海拔最高的山峰是？', a: '珠穆朗玛峰', options: ['珠穆朗玛峰', '乔戈里峰', '乞力马扎罗山', '富士山'] },
  { q: '下列哪种动物属于哺乳动物？', a: '鲸', options: ['企鹅', '鲸', '鲨鱼', '鳄鱼'] },
  { q: '汉字“休”由哪两个部分组成？', a: '人、木', options: ['人、木', '人、本', '禾、木', '木、目'] },
  { q: '电脑中的 CPU 主要负责什么？', a: '运算与控制', options: ['运算与控制', '存储照片', '播放声音', '连接网络'] },
  { q: '太阳看起来东升西落，主要是因为地球在？', a: '自西向东自转', options: ['自西向东自转', '自东向西自转', '公转速度变慢', '绕月球转动'] },
  { q: '下列哪一项不属于中国传统节日？', a: '圣诞节', options: ['春节', '端午节', '中秋节', '圣诞节'] },
  { q: '英文字母表一共有多少个字母？', a: '26', options: ['26', '24', '28', '30'] },
];
