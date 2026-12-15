// Shared helpers for the tool pages.
//
// KEEP THIS FILE SMALL. It is loaded by ~240 tool pages, so anything only one page
// needs belongs in that page, not here.
//
// 2026-11-16 (redundancy cleanup, BUG-550 follow-up): this file used to carry 28
// helpers. 26 of them (formatJSON, encodeBase64, timestampToDate, encodeURL,
// generateHash, generateCron, parseCron, updateNextRuns, generateUUID, createUUID,
// copyAllUUID, hexToRgb, rgbToHsl, ...) were legacy copies that no page ever
// called - every page that referenced them already shipped its own copy in the
// same scope, so the global binding was shadowed dead weight on all ~240 pages.
// They were removed; only the two helpers that pages really do call from the
// global scope stayed.
function showStatus(id,msg,type) {
  const el=document.getElementById(id);
  if(!el) return;
  const alertType = (type === 'success' ? 'success' : type === 'error' ? 'error' : type === 'warning' ? 'warning' : 'info');
  el.innerHTML = msg;
  el.className = 'tool-alert tool-alert--' + alertType + ' show';
  const tok = (el._stTok = (el._stTok || 0) + 1);
  setTimeout(function(){ if(el._stTok === tok) { el.className = 'tool-alert'; el.textContent = ''; } }, 3000);
}
function copyToClipboard(id, btn) { const el=document.getElementById(id); if(!el) return; const button=btn||document.activeElement; navigator.clipboard.writeText(el.value||el.textContent).then(function(){ if(button&&button.tagName==='BUTTON'){ var t=button.textContent; button.textContent='Copied!'; setTimeout(function(){ button.textContent=t; },1200); } }).catch(function(){ var el2=document.getElementById(id); if(el2){ el2.setAttribute('data-copied','1'); setTimeout(function(){ el2.removeAttribute('data-copied'); },1200); } }); }
