import * as DB from './db.js';
import { DEFAULT_BIO_RULES, DEFAULT_SPAM_RULES, CAPTCHA_PROVIDERS, providerKeys } from './config.js';
import { escapeHtml, isGroupAdmin, isPrimaryAdmin, isPrivilegedAdmin, sendMessage, tgCall } from './telegram.js';
import { handleVerifyDeepLink, punishBan, startVerification } from './actions.js';
import { runSetup } from './setup.js';
import { parseRules } from './rules.js';

function mainMenuKeyboard() {
  return [
    [{ text: '🧬 简介风控规则', callback_data: 'p:bio' }, { text: '💬 发言广告词', callback_data: 'p:spam' }],
    [{ text: '🕵️ 待复核', callback_data: 'p:cases' }, { text: '📜 拦截记录', callback_data: 'p:logs' }],
    [{ text: '⚙️ 验证与观察期', callback_data: 'p:verify' }, { text: '📋 授权群白名单', callback_data: 'p:wl' }],
    [{ text: '📚 题库管理', callback_data: 'p:qa' }, { text: '🩺 系统体检 / 修复', callback_data: 'p:doctor' }],
  ];
}

async function editOrSend(env, chatId, messageId, text, keyboard) {
  if (messageId) {
    try {
      return await tgCall(env, 'editMessageText', { chat_id: Number(chatId), message_id: Number(messageId), text, parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } });
    } catch (err) {
      if (String(err.message || '').includes('message is not modified')) return null;
      // 消息太旧或已被删除时回退为发一条新消息
    }
  }
  return sendMessage(env, chatId, text, { reply_markup: { inline_keyboard: keyboard } });
}

async function buildMenu(env, menuId = 'p:home') {
  if (menuId === 'p:home' || menuId === 'home') {
    const settings = await DB.getSettings(env, null);
    const pending = await DB.countCases(env);
    const qaCount = await DB.questionCount(env);
    const body = `<b>🛡 Telegram Guard Pro v10 控制台</b>\n\n` +
      `人机验证：<b>${settings.humanEnabled ? `✅ 开启（${escapeHtml(CAPTCHA_PROVIDERS[settings.captchaProvider].label)}）` : '🔴 关闭'}</b>\n` +
      `题库问答：<b>${settings.enableQa ? '✅ 开启' : '关闭'}</b>（${qaCount} 题）\n` +
      `观察期：<b>${settings.watchHours}h</b> / 禁外链 ${settings.watchBlockLinks ? '✅' : '❌'}\n` +
      `简介阈值：复核 ≥${settings.bioReviewScore} / 封禁 ≥${settings.bioBlockScore}\n` +
      `授权群白名单限制：${settings.whitelistOnly ? '✅ 仅白名单群启用' : '关闭（所有群均保护）'}`;
    return { body, keyboard: mainMenuKeyboard() };
  }

  if (menuId === 'p:bio' || menuId === 'p:spam') {
    const isBio = menuId === 'p:bio';
    const cfgKey = isBio ? 'bio_rules' : 'spam_rules';
    const list = parseRules((await DB.getSettings(env))[cfgKey], []);
    const lines = list.slice(0, 30).map((r, i) => `${i + 1}. [+${r.weight}] ${escapeHtml((r.terms || []).join(' + '))}`).join('\n');
    const delButtons = list.slice(0, 20).map((r, i) => [{ text: `删除 #${i + 1} (${r.weight}分)`, callback_data: `delrule:${isBio ? 'b' : 's'}:${i}` }]);
    return {
      body: `<b>${isBio ? '🧬 简介风控规则' : '💬 发言广告词规则'}</b>\n\n${lines || '暂无规则'}`,
      keyboard: [
        [{ text: '➕ 添加规则', callback_data: `cfg:add_${isBio ? 'bio' : 'spam'}_rule` }],
        ...(isBio ? [[{ text: '调整阈值(默认80/30)', callback_data: 'cfg:threshold' }]] : []),
        ...delButtons,
        [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }],
      ],
    };
  }

  if (menuId === 'p:verify') {
    const s = await DB.getSettings(env, null);
    const cur = providerKeys(s, s.captchaProvider);
    const stateIcon = (pid) => { const k = providerKeys(s, pid); return k.publicKey && k.secretKey ? '✅' : '⚪'; };
    return {
      body: `<b>⚙️ 验证方式与平台选择</b>\n\n题库验证：<b>${s.enableQa ? '✅ 开启' : '🔴 关闭'}</b>（当前 ${await DB.questionCount(env)} 题）\n人机验证：<b>${s.humanEnabled ? '✅ 开启' : '🔴 关闭'}</b>\n当前平台：<b>${escapeHtml(cur.label)}</b>（密钥 ${cur.publicKey && cur.secretKey ? '✅ 已配齐' : '⚠️ 未配齐'}）\n各平台密钥状态：极验 ${stateIcon('geetest')} / CF ${stateIcon('turnstile')} / Google ${stateIcon('recaptcha')}\n\n可组合：只开题库（默认）、只开人机验证、题库+人机验证。<b>禁止两个同时关闭</b>；开启人机或切换已启用平台前会检查对应平台密钥。三家密钥分开保存，互不影响。\n\n默认观察期：${s.watchHours} 小时 / 观察期禁外链 ${s.watchBlockLinks ? '开' : '关'}`,
      keyboard: [
        [{ text: s.humanEnabled ? '🔴 关闭人机验证' : '🟢 开启人机验证', callback_data: 'cfg:human' }, { text: s.enableQa ? '🔴 关闭题库' : '🟢 开启题库', callback_data: 'cfg:qa' }],
        [{ text: `${s.captchaProvider === 'geetest' ? '✅ ' : ''}极验 4 ${stateIcon('geetest')}`, callback_data: 'cfg:provider:geetest' }, { text: `${s.captchaProvider === 'turnstile' ? '✅ ' : ''}CF Turnstile ${stateIcon('turnstile')}`, callback_data: 'cfg:provider:turnstile' }],
        [{ text: `${s.captchaProvider === 'recaptcha' ? '✅ ' : ''}Google reCAPTCHA v2 ${stateIcon('recaptcha')}`, callback_data: 'cfg:provider:recaptcha' }],
        [{ text: `📝 设置 ${cur.shortLabel} ${cur.publicLabel}`, callback_data: `cfg:key:${cur.publicField}` }, { text: `🔑 设置 ${cur.shortLabel} ${cur.secretLabel}`, callback_data: `cfg:key:${cur.secretField}` }],
        [{ text: '🗝 管理全部平台密钥（提前配置备用平台）', callback_data: 'cfg:keymenu' }],
        [{ text: '修改观察期小时数', callback_data: 'cfg:watch' }, { text: s.watchBlockLinks ? '关闭观察期禁外链' : '开启观察期禁外链', callback_data: 'cfg:watch_links' }],
        [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }],
      ],
    };
  }

  if (menuId === 'cfg:keymenu') {
    const s = await DB.getSettings(env, null);
    const rows = [];
    for (const pid of ['geetest', 'turnstile', 'recaptcha']) {
      const k = providerKeys(s, pid);
      const icon = k.publicKey && k.secretKey ? '✅' : '⚪';
      rows.push([{ text: `${icon} ${k.shortLabel} · 设置 ${k.publicLabel}`, callback_data: `cfg:keycfg:${k.publicField}` }]);
      rows.push([{ text: `🔑 ${k.shortLabel} · 设置 ${k.secretLabel}`, callback_data: `cfg:keycfg:${k.secretField}` }]);
    }
    rows.push([{ text: '⬅️ 返回验证设置（不改变当前启用状态）', callback_data: 'p:verify' }]);
    return {
      body: '<b>🗝 全部平台密钥管理</b>\n\n在这里可以给任意平台提前填写密钥，<b>不会影响当前正在使用的人机平台和开关状态</b>。三家密钥分开保存，填入后立即保存。填齐备用平台后返回点选该平台即可切换。',
      keyboard: rows,
    };
  }

  if (menuId === 'p:cases') {
    const pendingCount = await DB.countCases(env);
    const cases = await DB.listCases(env, 'pending', 10);
    const lines = cases.map((c) => `• 用户 <code>${c.user_id}</code>，风险分 ${c.score}`).join('\n');
    const buttons = cases.map((c) => [{ text: `处理 ${c.user_id}（${c.score}分）`, callback_data: `case:${c.id}` }]);
    return { body: `<b>🕵️ 待复核记录（当前 ${pendingCount} 条）</b>\n\n${lines || '暂无待复核账号'}`, keyboard: [...buttons, [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }]] };
  }

  if (menuId === 'p:logs') {
    const logs = await DB.listLogs(env, 10);
    const lines = logs.map((l) => `• [${escapeHtml(l.action)}] u=${escapeHtml(l.user_id)} ${escapeHtml(l.reason.slice(0, 65))}`).join('\n');
    return { body: `<b>📜 最近 10 条风控记录</b>\n\n${lines || '暂无记录'}`, keyboard: [[{ text: '🔄 刷新', callback_data: 'p:logs' }], [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }]] };
  }

  if (menuId === 'p:wl') {
    const s = await DB.getSettings(env, null);
    return {
      body: `<b>📋 授权群白名单</b>\n\n“仅白名单群保护”：<b>${s.whitelistOnly ? '开启' : '关闭'}</b>\n白名单群：<code>${escapeHtml(s.whitelist.join(', ') || '空')}</code>\n\n开启后，只有名单内的群会启用验证和风控。`,
      keyboard: [
        [{ text: s.whitelistOnly ? '关闭仅白名单群保护' : '开启仅白名单群保护', callback_data: 'cfg:wl_mode' }],
        [{ text: '➕ 添加群 ID', callback_data: 'cfg:add_w' }, { text: '➖ 移除群 ID', callback_data: 'cfg:del_w' }],
        [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }],
      ],
    };
  }

  if (menuId === 'p:qa') {
    const list = await DB.listQuestions(env, 5);
    const sample = list.map((q) => {
      let title = q.question;
      try { const obj = JSON.parse(q.question); if (obj.t === 'select') title = `${obj.q}（选择题）`; } catch {}
      return `• ${escapeHtml(title)} → ${escapeHtml(q.answer)}`;
    }).join('\n');
    return {
      body: `<b>📚 题库管理</b>\n\n当前共 <b>${await DB.questionCount(env)}</b> 题（内置标准题库为 50 题，可叠加自定义题）。\n随机示例：\n${sample}`,
      keyboard: [
        [{ text: '📥 导入题库 JSON', callback_data: 'cfg:import_qa' }, { text: '🗑 清空题库', callback_data: 'cfg:clear_qa' }],
        [{ text: '🔧 一键补齐 / 恢复内置 50 题', callback_data: 'cfg:restore_qa' }],
        [{ text: '⬅️ 返回控制台', callback_data: 'p:home' }],
      ],
    };
  }

  if (menuId === 'cfg:clear_qa_confirm') {
    return { body: '<b>⚠️ 确认清空全部题库？</b>\n\n清空后不会自动恢复内置题（除非手动导入或重新初始化题库）。', keyboard: [
      [{ text: '确认清空', callback_data: 'cfg:clear_qa_yes' }, { text: '取消', callback_data: 'p:qa' }],
    ] };
  }

  if (menuId.startsWith('case:')) {
    const id = menuId.slice(5);
    const c = await DB.getCase(env, id);
    if (!c) return { body: '<b>该复核记录已不存在</b>', keyboard: [[{ text: '⬅️ 返回待复核列表', callback_data: 'p:cases' }]] };
    return {
      body: `<b>待复核详情</b>\n用户：<code>${c.user_id}</code>（群 <code>${c.chat_id}</code>）\n状态：${escapeHtml(c.status)}\n分数：<b>${c.score}</b>\n简介：\n<code>${escapeHtml(c.bio || '空')}</code>\n原因：${escapeHtml(c.reasons)}`,
      keyboard: [
        [{ text: '✅ 放行并验证', callback_data: `rv:pass:${c.id}` }, { text: '🚫 封禁', callback_data: `rv:ban:${c.id}` }],
        [{ text: '⬅️ 返回待复核列表', callback_data: 'p:cases' }],
      ],
    };
  }

  return buildMenu(env, 'p:home');
}

async function renderMenu(env, chatId, menuId, messageId = null, notice = '') {
  const menu = await buildMenu(env, menuId);
  const body = notice ? `${escapeHtml(notice)}\n\n${menu.body}` : menu.body;
  return editOrSend(env, chatId, messageId, body, menu.keyboard);
}

export async function sendAdminPanel(env, chatId) {
  return renderMenu(env, chatId, 'p:home', null);
}

async function beginInput(env, uid, chatId, messageId, state, prompt, returnTo) {
  const nextState = { ...state, returnTo, promptMessageId: messageId || null };
  await DB.setState(env, uid, nextState);
  await editOrSend(env, chatId, messageId, `📝 <b>输入设置</b>\n\n${prompt}\n\n输入错误可重试，点下方按钮取消。`, [[{ text: '⬅️ 取消并返回', callback_data: returnTo || 'p:home' }]]);
}

export async function handlePrivateMessage(env, origin, msg) {
  const uid = String(msg.from.id);
  const cid = msg.chat.id;
  const text = (msg.text || msg.caption || '').trim();
  const deepMatch = text.match(/^\/start(?:@\w+)?\s+v_([A-Za-z0-9_-]{16,64})$/);
  if (deepMatch) return handleVerifyDeepLink(env, origin, msg, deepMatch[1]);
  if (!isPrimaryAdmin(env, uid)) {
    if (/^\/start(?:@\w+)?(?:\s|$)/.test(text)) return sendMessage(env, cid, '👋 这是入群验证机器人。请回到你加入的群，点击群里的「点击进行验证」按钮进入私聊验证。');
    return;
  }

  const pendingState = await DB.getState(env, uid);
  if (/^\/cancel(?:@\w+)?$/i.test(text)) {
    await DB.delState(env, uid);
    if (pendingState?.promptMessageId) return renderMenu(env, cid, pendingState.returnTo || 'p:home', pendingState.promptMessageId, '已取消本次输入');
    return sendAdminPanel(env, cid);
  }

  // 输入向导进行中：只有非命令文本或 JSON 文件输入会交给向导；其他管理命令仍可正常使用。
  if (pendingState && (!text.startsWith('/') || (pendingState.type === 'import_qa' && msg.document))) {
    try {
      const feedback = await runStateInput(env, msg, pendingState, text);
      await DB.delState(env, uid);
      if (pendingState.promptMessageId) {
        return renderMenu(env, cid, pendingState.returnTo || 'p:home', pendingState.promptMessageId, feedback);
      }
      return renderMenu(env, cid, pendingState.returnTo || 'p:home', null, feedback);
    } catch (err) {
      // 保留 pendingState，让用户原地重试，绝不踢回首页。
      await DB.addLog(env, 'admin_input_error', { userId: uid, reason: err.message });
      await editOrSend(env, cid, pendingState.promptMessageId, `❌ <b>输入有误：${escapeHtml(err.message)}</b>\n\n状态已保留，请直接重新发送正确内容。`, [[{ text: '⬅️ 取消并返回', callback_data: pendingState.returnTo || 'p:home' }]]);
      return;
    }
  }

  const commandMatch = text.match(/^\/([a-zA-Z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!commandMatch) return sendMessage(env, cid, '请点面板按钮操作，或发送 /start 打开控制台。');
  const cmd = commandMatch[1].toLowerCase();
  const arg = (commandMatch[2] || '').trim();

  try {
    if (cmd === 'start' || cmd === 'admin') {
      await DB.delState(env, uid);
      return sendAdminPanel(env, cid);
    }
    if (cmd === 'setup' || cmd === 'doctor') {
      const r = await runSetup(env, origin);
      return sendMessage(env, cid, `🩺 <b>体检完成</b>\n数据库：${r.health.ok ? '✅' : '❌'}\nWebhook：${escapeHtml(r.webhook.url || '未绑定')}\n最近错误：${escapeHtml(r.webhook.last_error_message || '无')}`);
    }
    if (cmd === 'import_qa') {
      const raw = arg || msg.reply_to_message?.text || (msg.document ? await downloadText(env, msg.document) : '');
      if (!raw) {
        await DB.setState(env, uid, { type: 'import_qa', returnTo: 'p:qa', promptMessageId: null });
        return sendMessage(env, cid, '请直接发送题库 JSON 数组或 .json 文件。支持 {q,a} 与 options 选择题。');
      }
      const count = await DB.importQuestions(env, JSON.parse(raw));
      return renderMenu(env, cid, 'p:qa', null, `✅ 导入成功：新增 ${count} 题`);
    }
    if (cmd === 'clear_qa') {
      await DB.clearQuestions(env);
      return renderMenu(env, cid, 'p:qa', null, '✅ 题库已清空（不会自动重灌，可点「一键补齐/恢复内置 50 题」恢复）');
    }
    if (cmd === 'restore_qa') {
      const r = await DB.restoreBuiltinQuestions(env);
      return renderMenu(env, cid, 'p:qa', null, `✅ 已补齐内置题：本次新增 ${r.added} 题，当前共 ${r.total} 题`);
    }
    if (cmd === 'bio_add' || cmd === 'spam_add') {
      const item = parseRuleInput(arg);
      const cfgKey = cmd === 'bio_add' ? 'bio_rules' : 'spam_rules';
      const defaults = cfgKey === 'bio_rules' ? DEFAULT_BIO_RULES : DEFAULT_SPAM_RULES;
      const list = parseRules((await DB.getSettings(env))[cfgKey], defaults);
      item.id = `${cfgKey === 'bio_rules' ? 'b' : 's'}_${Date.now()}`;
      list.push(item);
      await DB.setConfig(env, cfgKey, JSON.stringify(list));
      return renderMenu(env, cid, cmd === 'bio_add' ? 'p:bio' : 'p:spam', null, `✅ 已添加：${item.terms.join(' + ')}`);
    }
    if (cmd === 'bio_threshold') {
      const [b, r] = arg.split(/[\s,，|]+/).map(Number);
      if (!Number.isFinite(b) || !Number.isFinite(r) || r > b || r < 1) throw new Error('格式：/bio_threshold 80 30');
      await DB.setConfig(env, 'bio_block_score', b);
      await DB.setConfig(env, 'bio_review_score', r);
      return renderMenu(env, cid, 'p:bio', null, `✅ 阈值已更新：${b}/${r}`);
    }
    if (cmd === 'watch') {
      const hours = Number.parseInt(arg, 10);
      if (!Number.isFinite(hours) || hours < 0 || hours > 720) throw new Error('请输入 0–720 的小时数');
      await DB.setConfig(env, 'watch_hours', hours);
      return renderMenu(env, cid, 'p:verify', null, `✅ 观察期已设为 ${hours} 小时`);
    }
    if (cmd === 'key') {
      const parts = arg.split(/\s+/);
      const key = String(parts.shift() || '').toLowerCase();
      const allowed = ['geetest_id', 'geetest_key', 'turnstile_site_key', 'turnstile_secret_key', 'recaptcha_site_key', 'recaptcha_secret_key'];
      if (!allowed.includes(key) || !parts.length) throw new Error('用法：/key geetest_id|geetest_key|turnstile_site_key|turnstile_secret_key|recaptcha_site_key|recaptcha_secret_key <值>');
      await tgCall(env, 'deleteMessage', { chat_id: cid, message_id: msg.message_id }, { retries: 1 }).catch(() => {});
      await DB.setConfig(env, key, parts.join(' '));
      return renderMenu(env, cid, 'p:verify', null, `✅ ${key} 已保存`);
    }
  } catch (err) {
    await DB.addLog(env, 'admin_command_error', { userId: uid, reason: err.message });
    return sendMessage(env, cid, `❌ ${escapeHtml(err.message)}`);
  }
  return sendMessage(env, cid, '可用命令：/start、/doctor、/setup、/import_qa、/clear_qa、/restore_qa、/bio_add 30|词1+词2、/bio_threshold 80 30、/watch 24、/key geetest_id|geetest_key <值>、/cancel');
}

async function downloadText(env, doc) {
  if (Number(doc.file_size || 0) > 2 * 1024 * 1024) throw new Error('题库文件不能超过 2MB');
  const info = await tgCall(env, 'getFile', { file_id: doc.file_id });
  const response = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${info.file_path}`);
  if (!response.ok) throw new Error('下载题库文件失败');
  return response.text();
}

function parseRuleInput(text) {
  const [scorePart, termsPart] = String(text || '').split('|');
  const weight = Number(scorePart);
  const terms = String(termsPart || '').split('+').map((s) => s.trim()).filter(Boolean);
  if (!Number.isFinite(weight) || weight < 1 || weight > 200 || !terms.length) throw new Error('格式：30|词1+词2（同一行内用 + 分隔的词须同时出现才计分，分数 1–200）');
  return { terms, weight };
}

async function runStateInput(env, msg, state, text) {
  const cid = msg.chat.id;
  if (state.type === 'add_bio_rule' || state.type === 'add_spam_rule') {
    const item = parseRuleInput(text);
    const cfgKey = state.type === 'add_bio_rule' ? 'bio_rules' : 'spam_rules';
    const list = parseRules((await DB.getSettings(env))[cfgKey], []);
    item.id = `u_${Date.now()}`;
    list.push(item);
    await DB.setConfig(env, cfgKey, JSON.stringify(list));
    await tgCall(env, 'deleteMessage', { chat_id: cid, message_id: msg.message_id }, { retries: 1 }).catch(() => {});
    return `✅ 已添加规则：${item.terms.join(' + ')}（+${item.weight}）`;
  }
  if (state.type === 'edit_bio_threshold') {
    const [b, r] = text.split(/[\s,，|]+/).map(Number);
    if (!Number.isFinite(b) || !Number.isFinite(r) || r > b || r < 1) throw new Error('请按“封禁分 复核分”回复，例如 80 30（复核分不能大于封禁分）');
    await DB.setConfig(env, 'bio_block_score', b);
    await DB.setConfig(env, 'bio_review_score', r);
    return `✅ 阈值已更新：封禁 ≥${b}，复核 ≥${r}`;
  }
  if (state.type === 'set_watch') {
    const h = Number.parseInt(text, 10);
    if (!Number.isFinite(h) || h < 0 || h > 720) throw new Error('请输入 0–720 的整数小时数');
    await DB.setConfig(env, 'watch_hours', h);
    return `✅ 默认观察期已设为 ${h} 小时`;
  }
  if (state.type === 'add_w' || state.type === 'del_w') {
    const id = text.trim();
    if (!/^-?\d+$/.test(id)) throw new Error('群 ID 应为数字（超级群通常是 -100 开头）');
    const s = await DB.getSettings(env, null);
    const list = new Set(s.whitelist);
    if (state.type === 'add_w') list.add(id); else list.delete(id);
    await DB.setConfig(env, 'whitelist', [...list].join(','));
    await tgCall(env, 'deleteMessage', { chat_id: cid, message_id: msg.message_id }, { retries: 1 }).catch(() => {});
    return `✅ 白名单已${state.type === 'add_w' ? '添加' : '移除'} ${id}`;
  }
  if (state.type === 'set_key') {
    await tgCall(env, 'deleteMessage', { chat_id: cid, message_id: msg.message_id }, { retries: 1 }).catch(() => {});
    await DB.setConfig(env, state.key, text.trim());
    return `✅ ${state.key} 已保存（原密钥消息已尝试撤回）`;
  }
  if (state.type === 'import_qa') {
    const raw = msg.text || msg.caption || msg.reply_to_message?.text || (msg.document ? await downloadText(env, msg.document) : '');
    if (!raw) throw new Error('未收到 JSON 内容或 .json 文件');
    const count = await DB.importQuestions(env, JSON.parse(raw));
    return `✅ 题库导入完成：新增 ${count} 题`;
  }
  throw new Error('未知的输入状态，请取消后重试');
}

async function applyHumanSwitch(env, enabled, provider) {
  await DB.setConfig(env, 'captcha_enabled', enabled ? 'true' : 'false');
  await DB.setConfig(env, 'geetest_enabled', enabled && provider === 'geetest' ? 'true' : 'false');
  await DB.setConfig(env, 'captcha_mode', enabled ? provider : 'off');
}

export async function handleCallback(env, origin, cb) {
  const d = cb.data || '';
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const uid = String(cb.from.id);
  const answer = (text = '', alert = false) => tgCall(env, 'answerCallbackQuery', { callback_query_id: cb.id, text, show_alert: alert }, { retries: 1 }).catch(() => {});

  if (d.startsWith('rv:')) {
    const [, action, caseId] = d.split(':');
    if (!chatId || !(await isPrivilegedAdmin(env, chatId, uid))) return answer('无权限（仅群主/群管理员可操作）', true);
    const item = await DB.getCase(env, caseId);
    if (!item) return answer('记录不存在', true);
    if (action === 'view') {
      const rules = JSON.parse(item.reasons || '[]').map(escapeHtml).join('<br>');
      const text = `<b>复核记录 ${escapeHtml(item.id)}</b>\n状态：${escapeHtml(item.status)}\n风险分：${item.score}\n\n简介快照：\n<code>${escapeHtml(item.bio || '（空简介/未获取到）')}</code>\n\n命中规则：<br>${rules}`;
      try { await sendMessage(env, cb.from.id, text); } catch { await sendMessage(env, chatId, text); }
      return answer('已查看');
    }
    const claimedCase = await DB.claimCase(env, item.id, uid);
    if (!claimedCase) return answer('该记录已被其他管理员处理或正在处理中', true);
    try {
      if (await isGroupAdmin(env, item.chat_id, item.user_id)) {
        await DB.reopenCase(env, item.id);
        return answer('该用户现在是群管理员，自动操作已跳过', true);
      }
      if (action === 'ban') {
        const done = await punishBan(env, { userId: item.user_id, chatId: item.chat_id, reason: '管理员复核封禁', messageIds: [] });
        if (!done) {
          await DB.reopenCase(env, item.id);
          return answer('目标为管理员或封禁被跳过', true);
        }
        await DB.resolveCase(env, item.id, 'banned', uid);
        await DB.addLog(env, 'review_ban', { userId: item.user_id, chatId: item.chat_id, reason: `by ${uid}` });
      } else {
        await startVerification(env, { id: Number(item.user_id), first_name: '用户' }, item.chat_id, origin);
        await DB.resolveCase(env, item.id, 'passed', uid);
        await DB.addLog(env, 'review_pass', { userId: item.user_id, chatId: item.chat_id, reason: `by ${uid}` });
      }
      if (item.message_id) await tgCall(env, 'deleteMessage', { chat_id: Number(item.chat_id), message_id: Number(item.message_id) }, { retries: 1 }).catch(() => {});
      await answer(action === 'ban' ? '已封禁' : '已放行并发送验证按钮');
      if (isPrimaryAdmin(env, uid) && String(chatId) !== String(item.chat_id)) {
        return renderMenu(env, chatId, 'p:cases', messageId, action === 'ban' ? '✅ 已封禁该成员' : '✅ 已放行，验证按钮已发到目标群');
      }
      return;
    } catch (err) {
      await DB.reopenCase(env, item.id).catch(() => {});
      await DB.addLog(env, 'review_action_failed', { userId: item.user_id, chatId: item.chat_id, reason: err.message });
      return answer(`处理失败，已恢复为待复核：${err.message}`.slice(0, 180), true);
    }
  }

  if (d.startsWith('ban_u:')) {
    if (!chatId || !(await isPrivilegedAdmin(env, chatId, uid))) return answer('无权限', true);
    const targetUid = d.split(':')[1];
    const done = await punishBan(env, { userId: targetUid, chatId: String(chatId), reason: `管理员按钮封禁 by ${uid}` }).catch(() => false);
    if (!done) return answer('未执行封禁：目标是主管理员/群管理员，或封禁接口失败', true);
    await DB.delPendingByUser(env, targetUid, String(chatId)).catch(() => {});
    if (messageId) await tgCall(env, 'deleteMessage', { chat_id: Number(chatId), message_id: Number(messageId) }, { retries: 1 }).catch(() => {});
    return answer('✅ 已封禁');
  }

  if (!d.startsWith('p:') && !d.startsWith('cfg:') && !d.startsWith('delrule:') && !d.startsWith('case:')) return;
  if (!isPrimaryAdmin(env, uid)) return answer('无权限：仅主管理员可修改全局配置', true);
  await DB.delState(env, uid);

  // 题库开关 + 人机总开关 + 平台单选；禁止双关，启用/切换前检查目标平台密钥。
  if (d === 'cfg:human' || d === 'cfg:geetest') {
    const s = await DB.getSettings(env, null);
    const cur = providerKeys(s, s.captchaProvider);
    if (s.humanEnabled) {
      if (!s.enableQa) {
        await answer('题库和人机验证不能同时关闭', true);
        return renderMenu(env, chatId, 'p:verify', messageId, '⚠️ 禁止两个同时关闭：请先开启题库，再关闭人机验证。');
      }
      await applyHumanSwitch(env, false, s.captchaProvider);
      await answer();
      return renderMenu(env, chatId, 'p:verify', messageId, '✅ 已关闭人机验证，当前为「只开题库」模式');
    }
    if (!cur.publicKey || !cur.secretKey) {
      await answer(`请先配置 ${cur.shortLabel} 的两个密钥`, true);
      return renderMenu(env, chatId, 'p:verify', messageId, `⚠️ ${cur.label} 密钥未配齐，未开启人机验证。请分别填写 ${cur.publicLabel} 和 ${cur.secretLabel}（存于 D1 后永久保留，也可配置对应 Worker Secrets）。`);
    }
    await applyHumanSwitch(env, true, s.captchaProvider);
    await answer();
    return renderMenu(env, chatId, 'p:verify', messageId, s.enableQa ? `✅ 已开启人机验证（${cur.label}），当前为「人机 + 题库」` : `✅ 已开启人机验证（${cur.label}），当前为「只开人机」`);
  }
  if (d.startsWith('cfg:provider:')) {
    const pid = d.split(':')[2];
    if (!CAPTCHA_PROVIDERS[pid]) return;
    const s = await DB.getSettings(env, null);
    const target = providerKeys(s, pid);
    if (s.humanEnabled && pid !== s.captchaProvider && (!target.publicKey || !target.secretKey)) {
      await answer(`${target.shortLabel} 密钥未配齐，暂不能切换`, true);
      return renderMenu(env, chatId, 'p:verify', messageId, `⚠️ 人机验证当前已开启。切换到 ${target.label} 前请先配齐它的 ${target.publicLabel} 与 ${target.secretLabel}（也可以先关闭人机总开关，再自由切换预选平台）。`);
    }
    await DB.setConfig(env, 'captcha_provider', pid);
    if (s.humanEnabled) await applyHumanSwitch(env, true, pid);
    await answer();
    return renderMenu(env, chatId, 'p:verify', messageId, `✅ 人机平台已切换为 ${target.label}（各家已填密钥均保留）`);
  }
  if (d === 'cfg:qa') {
    const s = await DB.getSettings(env, null);
    if (s.enableQa && !s.humanEnabled) {
      await answer('题库和人机验证不能同时关闭', true);
      return renderMenu(env, chatId, 'p:verify', messageId, '⚠️ 题库和人机验证不能同时关闭：请先开启人机验证，再关闭题库。');
    }
    await DB.setConfig(env, 'enable_qa', s.enableQa ? 'false' : 'true');
    await answer();
    return renderMenu(env, chatId, 'p:verify', messageId, `✅ 题库验证已${s.enableQa ? '关闭' : '开启'}`);
  }

  await answer();

  try {
    if (d === 'p:home' || d === 'refresh') return renderMenu(env, chatId, 'p:home', messageId);
    if (d === 'delrule:' || d.startsWith('delrule:')) {
      const [, kind, indexStr] = d.split(':');
      const cfgKey = kind === 'b' ? 'bio_rules' : 'spam_rules';
      const list = parseRules((await DB.getSettings(env))[cfgKey], []);
      list.splice(Number(indexStr), 1);
      await DB.setConfig(env, cfgKey, JSON.stringify(list));
      return renderMenu(env, chatId, kind === 'b' ? 'p:bio' : 'p:spam', messageId, '✅ 已删除该条规则');
    }

    if (d === 'cfg:watch_links') {
      const s = await DB.getSettings(env, null);
      await DB.setConfig(env, 'watch_block_links', s.watchBlockLinks ? 'false' : 'true');
      return renderMenu(env, chatId, 'p:verify', messageId, `✅ 观察期禁外链已${s.watchBlockLinks ? '关闭' : '开启'}`);
    }
    if (d === 'cfg:watch') {
      return beginInput(env, uid, chatId, messageId, { type: 'set_watch' }, '请输入默认新手观察期小时数（0–720 整数，0 为关闭；只影响之后通过验证的用户）。', 'p:verify');
    }
    if (d === 'cfg:threshold') {
      return beginInput(env, uid, chatId, messageId, { type: 'edit_bio_threshold' }, '请按“封禁分 复核分”格式回复，例如：80 30', 'p:bio');
    }
    if (d === 'cfg:add_bio_rule' || d === 'cfg:add_spam_rule') {
      return beginInput(env, uid, chatId, messageId, { type: d === 'cfg:add_bio_rule' ? 'add_bio_rule' : 'add_spam_rule' }, '请按格式回复：<code>30|关键词1+关键词2</code>\n同一行内用 + 分隔的词必须同时出现才加这一条分。', d === 'cfg:add_bio_rule' ? 'p:bio' : 'p:spam');
    }
    if (d.startsWith('cfg:key:') || d.startsWith('cfg:keycfg:')) {
      const key = d.startsWith('cfg:keycfg:') ? d.slice('cfg:keycfg:'.length) : d.slice('cfg:key:'.length);
      const meta = Object.values(CAPTCHA_PROVIDERS).find((m) => m.publicField === key || m.secretField === key);
      if (!meta) return;
      const label = meta.publicField === key ? `${meta.label} ${meta.publicLabel}` : `${meta.label} ${meta.secretLabel}（私钥发送后会尝试撤回消息）`;
      const returnTo = d.startsWith('cfg:keycfg:') ? 'cfg:keymenu' : 'p:verify';
      return beginInput(env, uid, chatId, messageId, { type: 'set_key', key }, `请直接回复${label}：`, returnTo);
    }
    if (d === 'cfg:add_w' || d === 'cfg:del_w') {
      return beginInput(env, uid, chatId, messageId, { type: d === 'cfg:add_w' ? 'add_w' : 'del_w' }, '请输入群数字 ID（如 -1001234567890）：', 'p:wl');
    }
    if (d === 'cfg:import_qa') {
      return beginInput(env, uid, chatId, messageId, { type: 'import_qa' }, '请发送 JSON 数组文本或 .json 文件：\n<code>[{"q":"3+4=?","a":"7"},{"q":"地球绕着什么转？","options":["月亮","太阳"],"a":"太阳"}]</code>', 'p:qa');
    }
    if (d === 'cfg:keymenu') return renderMenu(env, chatId, 'cfg:keymenu', messageId);
    if (d === 'cfg:clear_qa') return renderMenu(env, chatId, 'cfg:clear_qa_confirm', messageId);
    if (d === 'cfg:clear_qa_yes') {
      await DB.clearQuestions(env);
      return renderMenu(env, chatId, 'p:qa', messageId, '✅ 题库已清空（不会自动重灌，可随时点击补齐按钮恢复）');
    }
    if (d === 'cfg:restore_qa') {
      const r = await DB.restoreBuiltinQuestions(env);
      return renderMenu(env, chatId, 'p:qa', messageId, `✅ 内置题库已检查补齐：本次新增 ${r.added} 题，当前共 ${r.total} 题`);
    }
    if (d === 'cfg:wl_mode') {
      const s = await DB.getSettings(env, null);
      await DB.setConfig(env, 'whitelist_only', s.whitelistOnly ? 'false' : 'true');
      return renderMenu(env, chatId, 'p:wl', messageId, `✅ 仅白名单群保护已${s.whitelistOnly ? '关闭' : '开启'}`);
    }
    if (d === 'p:doctor') {
      await editOrSend(env, chatId, messageId, '🩺 <b>正在执行体检与 Webhook 修复，请稍候…</b>', []);
      const r = await runSetup(env, origin);
      return editOrSend(env, chatId, messageId, `🩺 <b>体检与修复已完成</b>\n\nD1：${r.health.ok ? '✅ 正常' : '❌ 异常'}\nBot：@${escapeHtml(r.botUsername || '')}\nWebhook：<code>${escapeHtml(r.webhook.url || '')}</code>\n最近错误：${escapeHtml(r.webhook.last_error_message || '无')}`, [[{ text: '⬅️ 返回控制台', callback_data: 'p:home' }]]);
    }
    if (d.startsWith('p:') || d.startsWith('case:')) return renderMenu(env, chatId, d, messageId);
  } catch (err) {
    await DB.addLog(env, 'admin_callback_error', { userId: uid, reason: err.message });
    await editOrSend(env, chatId, messageId, `❌ 面板操作失败：${escapeHtml(err.message)}`, [[{ text: '⬅️ 返回控制台', callback_data: 'p:home' }]]);
  }
}
