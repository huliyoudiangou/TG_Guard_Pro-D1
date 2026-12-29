import { escapeHtml } from './telegram.js';
import { randomToken } from './security.js';

export function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export async function verifyCaptcha(mode, token, settings, remoteIp) {
  if (mode === 'off') return { ok: true };
  if (!token) return { ok: false, error: '请先完成人机验证' };
  try {
    if (mode === 'geetest') {
      if (!settings.geetest_id || !settings.geetest_key) return { ok: false, error: '极验密钥未配置' };
      let params;
      try { params = JSON.parse(token); } catch { return { ok: false, error: '请先完成滑动验证' }; }
      const { hmacSha256 } = await import('./security.js');
      const signToken = await hmacSha256(settings.geetest_key, params.lot_number || '');
      const response = await fetch('https://gcaptcha4.geetest.com/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ lot_number: params.lot_number || '', captcha_output: params.captcha_output || '', pass_token: params.pass_token || '', gen_time: params.gen_time || '', sign_token: signToken }),
      });
      const result = await response.json();
      return result.status === 'success' && result.result === 'success' ? { ok: true } : { ok: false, error: '极验校验未通过' };
    }
    const isRecaptcha = mode === 'recaptcha';
    const secret = isRecaptcha ? settings.recaptcha_secret_key : settings.turnstile_secret_key;
    if (!secret) return { ok: false, error: `${isRecaptcha ? 'reCAPTCHA' : 'Turnstile'} 私钥未配置` };
    const url = isRecaptcha ? 'https://www.google.com/recaptcha/api/siteverify' : 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, response: token, remoteip: remoteIp || undefined }) });
    const result = await response.json();
    if (!result.success) return { ok: false, error: '人机验证失败，请重试' };
    if (Array.isArray(settings.expected_hostnames) && settings.expected_hostnames.length && result.hostname && !settings.expected_hostnames.includes(String(result.hostname).toLowerCase())) {
      return { ok: false, error: '人机验证域名与当前 Worker 不匹配' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `人机验证服务异常：${err.message}` };
  }
}

export function buildVerifyPage({ session, settings, origin, token, initData }) {
  const nonce = randomToken(16);
  const mode = settings.captcha_mode;
  let question;
  try { question = JSON.parse(session.question_json); } catch { question = { t: 'text', q: session.question_json }; }

  let scriptSrc = '';
  let widgetHtml = '';
  let initJs = '';
  if (mode === 'geetest') {
    scriptSrc = '<script src="https://static.geetest.com/v4/gt4.js"></script>';
    widgetHtml = '<div id="captcha-box"></div>';
    initJs = `initGeetest4({captchaId:${jsonForHtml(settings.geetest_id)},product:'float'},function(c){c.appendTo('#captcha-box');c.onSuccess(function(){tk=JSON.stringify(c.getValidate());chk()});window.gt=c});`;
  } else if (mode === 'recaptcha') {
    scriptSrc = '<script src="https://www.google.com/recaptcha/api.js" async defer></script>';
    widgetHtml = `<div class="g-recaptcha" data-sitekey="${escapeHtml(settings.recaptcha_site_key)}" data-callback="onCaptcha"></div>`;
  } else if (mode !== 'off') {
    scriptSrc = '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>';
    widgetHtml = `<div class="cf-turnstile" data-sitekey="${escapeHtml(settings.turnstile_site_key)}" data-callback="onCaptcha"></div>`;
  } else {
    widgetHtml = '<p style="color:#16803c">✅ 人机验证已关闭，请完成问答</p>';
  }

  const qaOn = settings.enableQa;
  let inputHtml = '';
  let inputJs = '';
  if (qaOn && question.t === 'select' && Array.isArray(question.o)) {
    const options = question.o.map((opt, index) => `<button type="button" class="opt" data-value="${escapeHtml(opt)}" data-i="${index}">${escapeHtml(opt)}</button>`).join('');
    inputHtml = `<div class="question">${escapeHtml(question.q)}</div><div class="grid">${options}</div><input id="ans" type="hidden">`;
    inputJs = `document.querySelectorAll('.opt').forEach(function(b){b.onclick=function(){document.querySelectorAll('.opt').forEach(function(x){x.classList.remove('selected')});b.classList.add('selected');document.getElementById('ans').value=b.dataset.value;chk()}});`;
  } else if (qaOn) {
    inputHtml = `<div class="question">${escapeHtml(question.q || question)}</div><input id="ans" autocomplete="off" placeholder="请输入答案">`;
    inputJs = `document.getElementById('ans').oninput=chk;`;
  } else {
    inputHtml = '<p>未开启题库问答，只需完成人机验证。</p>';
  }

  const submitUrl = `${origin}/submit`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>安全验证</title><script src="https://telegram.org/js/telegram-web-app.js"></script>${scriptSrc}<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#f2f4f8;margin:0;color:#17202a}.card{max-width:420px;margin:36px auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 24px #0001}.question{font-weight:700;font-size:18px;margin:16px 0}input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #ccd3dc;border-radius:10px;font-size:16px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px}.opt{padding:12px;border:1px solid #ccd3dc;background:#fff;border-radius:10px;font-size:16px}.opt.selected,#btn{background:#2aabee;color:#fff;border-color:#2aabee}#btn{width:100%;padding:13px;border:0;border-radius:10px;font-size:16px;margin-top:14px}#btn:disabled{opacity:.45}#msg{margin-top:12px;text-align:center;min-height:24px;font-weight:600}.hint{font-size:12px;color:#667085;line-height:1.5}</style></head><body><div class="card"><h2>🛡️ 入群安全验证</h2>${widgetHtml}${inputHtml}<button id="btn" disabled>提交验证</button><div id="msg"></div><p class="hint">验证会话仅本人可用，3 分钟内有效。请在 Telegram 内打开本页面。</p></div>
<script nonce="${nonce}">var tg=window.Telegram&&window.Telegram.WebApp;if(tg){tg.ready();tg.expand();}var tk='',initData=(tg&&tg.initData)?tg.initData:'';function chk(){var ok=${mode === 'off' ? 'true' : '!!tk'};var ans=document.getElementById('ans');if(${qaOn ? 'true' : 'false'}&&(!ans||!ans.value.trim()))ok=false;document.getElementById('btn').disabled=!ok;}window.onCaptcha=function(t){tk=t;chk()};${inputJs}chk();document.getElementById('btn').onclick=async function(){var b=document.getElementById('btn'),m=document.getElementById('msg');b.disabled=true;m.textContent='⏳ 提交中...';try{var r=await fetch(${jsonForHtml(submitUrl)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${jsonForHtml(token)},initData:initData,t:tk,a:document.getElementById('ans')?document.getElementById('ans').value:''})});var d=await r.json();if(d.ok){m.style.color='#16803c';m.textContent='✅ 验证通过，正在返回群聊';setTimeout(function(){if(tg)tg.close()},1200)}else{m.style.color='#d92d20';m.textContent='❌ '+(d.msg||'验证失败');if(d.retry===false)return}}catch(e){m.style.color='#d92d20';m.textContent='❌ '+e}b.disabled=false;chk()};</script></body></html>`;
}
