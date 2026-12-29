export const VERSION = '10.0.3';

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
  enable_qa: 'true',
  question: '1+1=?',
  answer: '2',
  bio_rules: JSON.stringify(DEFAULT_BIO_RULES),
  spam_rules: JSON.stringify(DEFAULT_SPAM_RULES),
  bio_block_score: '80',
  bio_review_score: '30',
  watch_hours: '24',
  watch_block_links: 'true',
  verified_ttl_days: '7',
  whitelist_only: 'false',
  whitelist: '',
  turnstile_site_key: '',
  turnstile_secret_key: '',
  recaptcha_site_key: '',
  recaptcha_secret_key: '',
  geetest_id: '',
  geetest_key: '',
};

export const DEFAULT_QUESTIONS = [
  ['3+4=?', '7'], ['8-5=?', '3'], ['2×6=?', '12'], ['9+8=?', '17'], ['20÷4=?', '5'],
  ['7+6=?', '13'], ['15-7=?', '8'], ['4×5=?', '20'], ['36÷6=?', '6'], ['11+9=?', '20'],
  ['18-9=?', '9'], ['3×7=?', '21'], ['42÷7=?', '6'], ['12+15=?', '27'], ['25-8=?', '17'],
  ['5×8=?', '40'], ['63÷9=?', '7'], ['14+6=?', '20'], ['30-12=?', '18'], ['6×7=?', '42'],
];
