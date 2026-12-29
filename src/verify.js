import { escapeHtml } from './telegram.js';
import { hmacSha256 } from './security.js';

export function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export async function verifyCaptcha(mode, token, settings, remoteIp) {
  if (mode === 'off') return { ok: true };
  if (mode !== 'geetest') return { ok: false, error: '不支持的人机验证模式' };
  if (!settings.geetest_id || !settings.geetest_key) return { ok: false, error: '极验 captcha_id 或 captcha_key 未配置' };
  if (!token || String(token).length > 4096) return { ok: false, error: '请先完成极验验证' };

  try {
    let params;
    try { params = JSON.parse(token); } catch { return { ok: false, error: '极验验证数据格式不正确，请重新验证' }; }
    for (const field of ['lot_number', 'captcha_output', 'pass_token', 'gen_time']) {
      if (!params[field] || typeof params[field] !== 'string') return { ok: false, error: '请先完成极验验证' };
    }
    const signToken = await hmacSha256(settings.geetest_key, params.lot_number);
    const response = await fetch(`https://gcaptcha4.geetest.com/validate?captcha_id=${encodeURIComponent(settings.geetest_id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        lot_number: params.lot_number,
        captcha_output: params.captcha_output,
        pass_token: params.pass_token,
        gen_time: params.gen_time,
        sign_token: signToken,
      }),
    });
    const result = await response.json().catch(() => null);
    const ok = Boolean(response.ok && result && result.status === 'success' && result.result === 'success' && result.reason !== 'bypass status');
    return ok ? { ok: true } : { ok: false, error: '极验校验未通过，请重新完成极验' };
  } catch (err) {
    return { ok: false, error: `极验服务连接异常：${err.message}` };
  }
}

export function buildVerifyPage({ session, settings, origin, token }) {
  const gtOn = settings.geetestEnabled === true;
  const qaOn = settings.enableQa === true;
  let question = { t: 'text', q: '' };
  try { question = JSON.parse(session.question_json); } catch { question = { t: 'text', q: String(session.question_json || '') }; }

  const widgetHtml = gtOn
    ? `<section class="section"><h3>① 完成极验验证</h3><div id="captcha-box"></div><div id="gt-status" class="status">⏳ 正在加载极验组件…</div><button type="button" id="gt-retry" class="secondary" style="display:none">重新加载极验组件</button></section>`
    : '';
  const questionTitle = gtOn ? '② 完成题库验证' : '请完成下方验证题';

  let inputHtml = '';
  if (qaOn && question.t === 'select' && Array.isArray(question.o)) {
    const options = question.o.map((opt, index) => `<button type="button" class="opt" data-index="${index}">${escapeHtml(opt)}</button>`).join('');
    inputHtml = `<div class="question">${escapeHtml(question.q)}</div><p class="hint">直接点击正确答案选项即可</p><div class="grid">${options}</div><input id="ans" type="hidden">`;
  } else if (qaOn) {
    const qText = question.q || (typeof question === 'string' ? question : '');
    inputHtml = `<div class="question">${escapeHtml(qText)}</div><input id="ans" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="在此输入答案">`;
  } else {
    inputHtml = '<p class="hint">已完成极验后点击提交即可。</p>';
  }

  const sectionLabel = gtOn && qaOn ? `<h3>② 完成题库验证</h3>` : (qaOn ? `<h3>${questionTitle}</h3>` : '');
  const clientConfig = {
    gtOn,
    qaOn,
    captchaId: String(settings.geetest_id || ''),
    submitUrl: `${origin}/submit`,
    token,
    questionOptions: qaOn && question.t === 'select' && Array.isArray(question.o) ? question.o.map(String) : [],
  };

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer"><title>入群安全验证</title><script src="https://telegram.org/js/telegram-web-app.js"></script><style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:#f2f4f8;margin:0;padding:16px;color:#17202a;box-sizing:border-box}.card{max-width:440px;margin:12px auto;background:#fff;border-radius:16px;padding:22px;box-shadow:0 4px 24px #0001;box-sizing:border-box}h2{margin:0 0 16px;font-size:22px}h3{font-size:16px;margin:8px 0 12px;color:#344054}.question{font-weight:700;font-size:18px;margin:12px 0;line-height:1.5}input[type=text]{width:100%;box-sizing:border-box;padding:13px;border:1px solid #ccd3dc;border-radius:10px;font-size:16px;margin-bottom:6px}input[type=text]:focus{outline:2px solid #7cc8f5;border-color:#2aabee}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 4px}.opt{padding:13px 10px;border:1px solid #ccd3dc;background:#fff;border-radius:10px;font-size:16px;color:#17202a;cursor:pointer}.opt.selected{background:#2aabee;color:#fff;border-color:#2aabee}#btn{width:100%;padding:14px;border:0;border-radius:10px;font-size:17px;font-weight:600;margin-top:16px;background:#2aabee;color:#fff;cursor:pointer}#btn:disabled{opacity:.4;cursor:not-allowed}.secondary{width:100%;padding:11px;border:1px solid #2aabee;border-radius:10px;font-size:14px;background:#fff;color:#1683c7;margin-top:8px;cursor:pointer}.status{font-size:14px;color:#667085;margin-top:10px;line-height:1.5}.status.ok{color:#16803c;font-weight:600}.status.err{color:#d92d20;font-weight:600}#msg{margin-top:14px;text-align:center;min-height:24px;font-weight:600;font-size:15px;line-height:1.4}.hint{font-size:13px;color:#667085;line-height:1.6;margin:12px 0 0}.section{border-bottom:1px solid #eef0f4;padding-bottom:16px;margin-bottom:16px}#captcha-box{min-height:0}</style></head><body><div class="card"><h2>🛡️ 入群安全验证</h2>${widgetHtml}${qaOn ? `<section>${sectionLabel}${inputHtml}</section>` : ''}${!qaOn ? inputHtml : ''}<button id="btn" type="button" disabled>提交验证</button><div id="msg"></div><p class="hint">验证仅限本人使用，3 分钟内有效。请勿将链接转发给他人。</p></div>
<script>
(function(){
'use strict';
var cfg=${jsonForHtml(clientConfig)};
var tg=window.Telegram&&window.Telegram.WebApp;
if(tg){try{tg.ready();tg.expand();}catch(e){}}
var initData=(tg&&tg.initData)?tg.initData:'';
var tk='',submitting=false,gtWidget=null,gtBound=false;
var btn=document.getElementById('btn'),msgEl=document.getElementById('msg');
var statusEl=document.getElementById('gt-status'),retryBtn=document.getElementById('gt-retry');
function getAnswer(){var el=document.getElementById('ans');return el?String(el.value||'').trim():'';}
function checkState(){btn.disabled=submitting||(cfg.gtOn&&!tk)||(cfg.qaOn&&!getAnswer());}
function setStatus(text,kind){if(!statusEl)return;statusEl.textContent=text;statusEl.className='status'+(kind?' '+kind:'');}
function showGtError(text){tk='';setStatus(text,'err');if(retryBtn)retryBtn.style.display='block';checkState();}
if(retryBtn)retryBtn.onclick=function(){location.reload();};
if(cfg.gtOn){
  if(!cfg.captchaId){showGtError('极验 captcha_id 未配置，请联系管理员在后台配置密钥');}
  else{
    var script=document.createElement('script');
    script.src='https://static.geetest.com/v4/gt4.js';
    script.async=true;
    script.onload=function(){
      try{
        if(typeof window.initGeetest4!=='function'){showGtError('极验组件脚本不完整，请重试');return;}
        window.initGeetest4({captchaId:cfg.captchaId,product:'float'},function(c){
          gtBound=true;
          try{
            gtWidget=c;
            c.appendTo('#captcha-box');
            setStatus('请点击或滑动完成上方极验验证');
            c.onSuccess(function(){
              try{
                var v=c.getValidate();
                if(!v||!v.lot_number){showGtError('未取得极验凭证，请重新验证');return;}
                tk=JSON.stringify(v);
                setStatus('✅ 极验验证已通过','ok');
                checkState();
              }catch(e){showGtError('读取极验凭证失败，请重试');}
            });
            c.onError(function(){showGtError('极验组件出现异常，请点击下方按钮重试');});
          }catch(e){showGtError('极验初始化失败：'+(e.message||e));}
        });
        setTimeout(function(){if(!gtBound&&!tk) { setStatus('极验加载较慢：若长时间未出现滑块，请点击下方重试','err'); if(retryBtn)retryBtn.style.display='block'; }},12000);
      }catch(e){showGtError('极验初始化异常：'+(e.message||e));}
    };
    script.onerror=function(){showGtError('极验脚本加载失败，请检查网络后点击重试');};
    document.head.appendChild(script);
  }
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
  if(cfg.gtOn&&!tk){msgEl.style.color='#d92d20';msgEl.textContent='请先完成极验验证';return;}
  if(cfg.qaOn&&!getAnswer()){msgEl.style.color='#d92d20';msgEl.textContent='请填写或选择答案';return;}
  submitting=true;btn.disabled=true;btn.textContent='提交中…';
  msgEl.style.color='#667085';msgEl.textContent='⏳ 正在校验…';
  try{
    var r=await fetch(cfg.submitUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:cfg.token,initData:initData,t:tk,a:getAnswer()})});
    var d=await r.json();
    if(d.ok){
      msgEl.style.color='#16803c';msgEl.textContent='✅ 验证通过，即将关闭页面';
      setTimeout(function(){if(tg)tg.close();},1000);
      btn.textContent='已通过';
      return;
    }
    msgEl.style.color='#d92d20';msgEl.textContent='❌ '+(d.msg||'验证失败');
    if(d.resetCaptcha){
      tk='';
      if(gtWidget&&typeof gtWidget.reset==='function'){try{gtWidget.reset();}catch(e){}}
      setStatus('请重新完成极验验证');
    }
    if(d.retry===false){btn.textContent='请回群重新获取验证';return;}
  }catch(e){msgEl.style.color='#d92d20';msgEl.textContent='❌ 网络异常：'+e;}
  submitting=false;btn.textContent='提交验证';checkState();
};
})();
</script></body></html>`;
}
