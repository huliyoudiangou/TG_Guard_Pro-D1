import { escapeHtml } from './telegram.js';
import { hmacSha256 } from './security.js';
import { providerKeys, CAPTCHA_PROVIDERS } from './config.js';

export function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export async function verifyCaptcha(mode, token, settings, remoteIp) {
  if (mode === 'off') return { ok: true };
  if (!['geetest', 'turnstile', 'recaptcha'].includes(mode)) return { ok: false, error: '不支持的人机验证平台' };
  const keys = providerKeys({ ...settings, captchaProvider: mode }, mode);
  if (!keys.publicKey || !keys.secretKey) return { ok: false, error: `${keys.label} 密钥未配置完整` };
  if (!token || String(token).length > 4096) return { ok: false, error: `请先完成${keys.label}验证` };

  try {
    if (mode === 'geetest') {
      let params;
      try { params = JSON.parse(token); } catch { return { ok: false, error: '极验验证数据格式不正确，请重新验证' }; }
      for (const field of ['lot_number', 'captcha_output', 'pass_token', 'gen_time']) {
        if (!params[field] || typeof params[field] !== 'string') return { ok: false, error: '请先完成极验验证' };
      }
      const signToken = await hmacSha256(keys.secretKey, params.lot_number);
      const response = await fetch(`https://gcaptcha4.geetest.com/validate?captcha_id=${encodeURIComponent(keys.publicKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ lot_number: params.lot_number, captcha_output: params.captcha_output, pass_token: params.pass_token, gen_time: params.gen_time, sign_token: signToken }),
      });
      const result = await response.json().catch(() => null);
      const ok = Boolean(response.ok && result && result.status === 'success' && result.result === 'success' && result.reason !== 'bypass status');
      return ok ? { ok: true } : { ok: false, error: '极验校验未通过，请重新完成极验' };
    }

    const endpoint = mode === 'turnstile'
      ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
      : 'https://www.google.com/recaptcha/api/siteverify';
    const bodyParams = { secret: keys.secretKey, response: token };
    if (remoteIp) bodyParams.remoteip = remoteIp;
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(bodyParams) });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.success !== true) {
      return { ok: false, error: `${keys.label} 校验未通过，请重新完成验证` };
    }
    if (Array.isArray(settings.expected_hostnames) && settings.expected_hostnames.length) {
      const gotHost = String(result.hostname || '').toLowerCase();
      if (!gotHost || !settings.expected_hostnames.includes(gotHost)) {
        return { ok: false, error: `${keys.label} 验证域名与当前 Worker 不匹配` };
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `${keys.label} 服务连接异常：${err.message}` };
  }
}

export function buildVerifyPage({ session, settings, origin, token }) {
  const humanOn = settings.humanEnabled === true;
  const mode = humanOn ? (settings.captchaProvider || 'geetest') : 'off';
  const meta = CAPTCHA_PROVIDERS[mode] || CAPTCHA_PROVIDERS.geetest;
  const keys = providerKeys(settings, humanOn ? mode : 'geetest');
  const qaOn = settings.enableQa === true;

  const widgetHtml = humanOn
    ? `<section class="section"><h3>① 完成人机验证（${escapeHtml(meta.label)}）</h3><div id="captcha-box"></div><div id="gt-status" class="status">⏳ 正在加载验证组件…</div><button type="button" id="gt-retry" class="secondary" style="display:none">重新加载验证组件</button></section>`
    : '';

  let inputHtml = '';
  if (qaOn && questionIsSelect(session)) {
    const q = parseQuestion(session);
    const options = q.o.map((opt, index) => `<button type="button" class="opt" data-index="${index}">${escapeHtml(opt)}</button>`).join('');
    inputHtml = `<div class="question">${escapeHtml(q.q)}</div><p class="hint">直接点击正确答案选项即可</p><div class="grid">${options}</div><input id="ans" type="hidden">`;
  } else if (qaOn) {
    const q = parseQuestion(session);
    const qText = q.q || (typeof q === 'string' ? q : '');
    inputHtml = `<div class="question">${escapeHtml(qText)}</div><input id="ans" type="text" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="在此输入答案">`;
  } else {
    inputHtml = '<p class="hint">完成上方验证后点击提交即可。</p>';
  }

  const sectionLabel = humanOn && qaOn ? '<h3>② 完成题库验证</h3>' : (qaOn ? '<h3>请完成下方验证题</h3>' : '');
  const clientConfig = {
    humanOn,
    mode,
    publicKey: humanOn ? keys.publicKey : '',
    qaOn,
    submitUrl: `${origin}/submit`,
    token,
    questionOptions: qaOn && questionIsSelect(session) ? parseQuestion(session).o.map(String) : [],
  };

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer"><title>入群安全验证</title><script src="https://telegram.org/js/telegram-web-app.js"></script><style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:#f2f4f8;margin:0;padding:16px;color:#17202a;box-sizing:border-box}.card{max-width:440px;margin:12px auto;background:#fff;border-radius:16px;padding:22px;box-shadow:0 4px 24px #0001;box-sizing:border-box}h2{margin:0 0 16px;font-size:22px}h3{font-size:16px;margin:8px 0 12px;color:#344054}.question{font-weight:700;font-size:18px;margin:12px 0;line-height:1.5}input[type=text]{width:100%;box-sizing:border-box;padding:13px;border:1px solid #ccd3dc;border-radius:10px;font-size:16px;margin-bottom:6px}input[type=text]:focus{outline:2px solid #7cc8f5;border-color:#2aabee}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 4px}.opt{padding:13px 10px;border:1px solid #ccd3dc;background:#fff;border-radius:10px;font-size:16px;color:#17202a;cursor:pointer}.opt.selected{background:#2aabee;color:#fff;border-color:#2aabee}#btn{width:100%;padding:14px;border:0;border-radius:10px;font-size:17px;font-weight:600;margin-top:16px;background:#2aabee;color:#fff;cursor:pointer}#btn:disabled{opacity:.4;cursor:not-allowed}.secondary{width:100%;padding:11px;border:1px solid #2aabee;border-radius:10px;font-size:14px;background:#fff;color:#1683c7;margin-top:8px;cursor:pointer}.status{font-size:14px;color:#667085;margin-top:10px;line-height:1.5}.status.ok{color:#16803c;font-weight:600}.status.err{color:#d92d20;font-weight:600}#msg{margin-top:14px;text-align:center;min-height:24px;font-weight:600;font-size:15px;line-height:1.4}.hint{font-size:13px;color:#667085;line-height:1.6;margin:8px 0 12px}.hint.last{margin-top:12px;margin-bottom:0}.section{border-bottom:1px solid #eef0f4;padding-bottom:16px;margin-bottom:16px}</style></head><body><div class="card"><h2>🛡️ 入群安全验证</h2>${widgetHtml}${qaOn ? `<section>${sectionLabel}${inputHtml}</section>` : inputHtml}<button id="btn" type="button" disabled>提交验证</button><div id="msg"></div><p class="hint hint last">验证仅限本人使用，3 分钟内有效。请勿将链接转发给他人。</p></div>
<script>
(function(){
'use strict';
var cfg=${jsonForHtml(clientConfig)};
var tg=window.Telegram&&window.Telegram.WebApp;
if(tg){try{tg.ready();tg.expand();}catch(e){}}
var initData=(tg&&tg.initData)?tg.initData:'';
var tk='',submitting=false,widgetId=null,gtWidget=null,widgetRendered=false;
var btn=document.getElementById('btn'),msgEl=document.getElementById('msg');
var statusEl=document.getElementById('gt-status'),retryBtn=document.getElementById('gt-retry');
function getAnswer(){var el=document.getElementById('ans');return el?String(el.value||'').trim():'';}
function checkState(){btn.disabled=submitting||(cfg.humanOn&&!tk)||(cfg.qaOn&&!getAnswer());}
function setStatus(text,kind){if(!statusEl)return;statusEl.textContent=text;statusEl.className='status'+(kind?' '+kind:'');}
function showRetry(text){tk='';setStatus(text,'err');if(retryBtn)retryBtn.style.display='block';checkState();}
function setToken(tokenValue){
  if(!tokenValue){showRetry('未取得验证凭证，请重新完成验证');return;}
  tk=String(tokenValue);if(retryBtn)retryBtn.style.display='none';
  setStatus('✅ 人机验证已通过','ok');checkState();
}
function resetWidget(){
  tk='';
  try{
    if(cfg.mode==='geetest'&&gtWidget&&typeof gtWidget.reset==='function')gtWidget.reset();
    else if(cfg.mode==='turnstile'&&window.turnstile&&widgetId!==null&&widgetId!==undefined)window.turnstile.reset(widgetId);
    else if(cfg.mode==='recaptcha'&&window.grecaptcha&&widgetId!==null&&widgetId!==undefined)window.grecaptcha.reset(widgetId);
  }catch(e){}
  setStatus('请重新完成人机验证');checkState();
}
if(retryBtn)retryBtn.onclick=function(){location.reload();};
function loadExternalScript(src,onload){
  var script=document.createElement('script');
  script.src=src;script.async=true;
  if(cfg.mode==='recaptcha')script.defer=true;
  script.onload=onload;
  script.onerror=function(){showRetry('验证脚本加载失败，请检查网络后点击下方重试');};
  document.head.appendChild(script);
}
function renderGeetest(){
  try{
    if(typeof window.initGeetest4!=='function'){showRetry('极验脚本不完整，请点击重试');return;}
    window.initGeetest4({captchaId:cfg.publicKey,product:'float'},function(c){
      gtWidget=c;widgetRendered=true;
      try{
        c.appendTo('#captcha-box');
        setStatus('请完成上方极验验证');
        c.onSuccess(function(){
          try{var v=c.getValidate();if(!v||!v.lot_number){showRetry('未取得极验凭证，请重试');return;}setToken(JSON.stringify(v));}
          catch(e){showRetry('读取极验凭证失败，请点击重试');}
        });
        c.onError(function(){tk='';setStatus('极验出现异常，请重新验证','err');checkState();});
      }catch(e){showRetry('极验初始化失败：'+(e.message||e));}
    });
  }catch(e){showRetry('极验初始化异常：'+(e.message||e));}
}
function renderTurnstile(){
  try{
    if(!window.turnstile||typeof window.turnstile.render!=='function'){showRetry('Turnstile 组件尚未就绪，请点击重试');return;}
    widgetId=window.turnstile.render('#captcha-box',{
      sitekey:cfg.publicKey,
      callback:function(t){setToken(t);},
      'expired-callback':function(){tk='';setStatus('人机验证已过期，请重新完成验证');checkState();},
      'error-callback':function(){showRetry('Turnstile 组件异常，请点击重试');}
    });
    widgetRendered=true;
    setStatus('请完成上方 Cloudflare Turnstile 验证');
  }catch(e){showRetry('Turnstile 初始化失败：'+(e.message||e));}
}
function renderRecaptcha(){
  try{
    if(!window.grecaptcha||typeof window.grecaptcha.render!=='function'){showRetry('Google 验证组件尚未就绪，请点击重试');return;}
    widgetId=window.grecaptcha.render('captcha-box',{
      sitekey:cfg.publicKey,
      callback:function(t){setToken(t);},
      'expired-callback':function(){tk='';setStatus('人机验证已过期，请重新勾选验证');checkState();},
      'error-callback':function(){showRetry('Google reCAPTCHA 出现异常，请点击重试');}
    });
    widgetRendered=true;
    setStatus('请勾选上方「我不是机器人」完成验证');
  }catch(e){showRetry('Google reCAPTCHA 初始化失败：'+(e.message||e));}
}
if(cfg.humanOn){
  if(!cfg.publicKey){showRetry('当前平台公开密钥未配置，请联系管理员');}
  else if(cfg.mode==='geetest'){
    loadExternalScript('https://static.geetest.com/v4/gt4.js',renderGeetest);
  }else if(cfg.mode==='turnstile'){
    loadExternalScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',renderTurnstile);
  }else if(cfg.mode==='recaptcha'){
    window.__guardRecaptchaReady=function(){renderRecaptcha();};
    loadExternalScript('https://www.google.com/recaptcha/api.js?onload=__guardRecaptchaReady&render=explicit',function(){
      setTimeout(function(){if(!widgetRendered&&!tk){setStatus('Google 验证仍在加载，若未显示请稍候或重试');}},3000);
    });
  }
  setTimeout(function(){if(!widgetRendered&&!tk){setStatus('验证组件加载较慢，若长时间未显示请点击下方重试','err');if(retryBtn)retryBtn.style.display='block';}},15000);
}
var ansEl=document.getElementById('ans');
if(ansEl){ansEl.addEventListener('input',checkState);ansEl.addEventListener('change',checkState);ansEl.addEventListener('keyup',checkState);}
var optBtns=document.querySelectorAll('.opt');
optBtns.forEach(function(b){
  b.addEventListener('click',function(){
    optBtns.forEach(function(x){x.classList.remove('selected');});
    b.classList.add('selected');
    var value=cfg.questionOptions[Number(b.getAttribute('data-index'))];
    document.getElementById('ans').value=value==null?'':value;
    checkState();
  });
});
checkState();
btn.onclick=async function(){
  if(submitting)return;
  if(cfg.humanOn&&!tk){msgEl.style.color='#d92d20';msgEl.textContent='请先完成人机验证';return;}
  if(cfg.qaOn&&!getAnswer()){msgEl.style.color='#d92d20';msgEl.textContent='请填写或选择答案';return;}
  submitting=true;btn.disabled=true;btn.textContent='提交中…';
  msgEl.style.color='#667085';msgEl.textContent='⏳ 正在校验…';
  try{
    var r=await fetch(cfg.submitUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:cfg.token,initData:initData,t:tk,a:getAnswer()})});
    var d=await r.json();
    if(d.ok){
      msgEl.style.color='#16803c';msgEl.textContent='✅ 验证通过，即将关闭页面';
      setTimeout(function(){if(tg)tg.close();},1000);
      btn.textContent='已通过';return;
    }
    msgEl.style.color='#d92d20';msgEl.textContent='❌ '+(d.msg||'验证失败');
    if(d.resetCaptcha)resetWidget();
    if(d.retry===false){btn.textContent='请回群重新获取验证';return;}
  }catch(e){msgEl.style.color='#d92d20';msgEl.textContent='❌ 网络异常：'+e;}
  submitting=false;btn.textContent='提交验证';checkState();
};
})();
</script></body></html>`;
}

function parseQuestion(session) {
  try { return JSON.parse(session.question_json); } catch { return { t: 'text', q: String(session.question_json || '') }; }
}

function questionIsSelect(session) {
  const q = parseQuestion(session);
  return q && q.t === 'select' && Array.isArray(q.o);
}
