/**
 * "Feito com WOMB" — the engine's creation mark. Every game built on Womb opens with this splash
 * (logo + name), like other engines do. It is part of the engine runtime, so it ships in every
 * preview and in every export (web, desktop, Android). Games must not remove or hide it.
 *
 * The splash doesn't block the game: it loads underneath and the overlay fades out by itself.
 * It is shorter inside the editor preview, which reloads often.
 */
const inEditor = (() => { try { return window.parent !== window; } catch { return true; } })();

const CSS = `
#womb-splash{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
  background:radial-gradient(ellipse at 50% 45%,#1c0f22 0%,#0b0710 70%);pointer-events:none;opacity:1;transition:opacity .6s ease;
  font-family:ui-sans-serif,system-ui,'Segoe UI',Roboto,sans-serif;color:#eee6ef;-webkit-user-select:none;user-select:none}
#womb-splash.out{opacity:0}
#womb-splash .wo{width:min(22vmin,140px);aspect-ratio:1;border-radius:50%;
  background:radial-gradient(circle at 60% 55%,#0d0811 0 28%,#e4577c 30% 70%,#ff9fc0 100%);
  box-shadow:0 0 60px #e4577c99,0 0 140px #e4577c44;animation:womb-in .9s cubic-bezier(.2,.9,.3,1.2) both,womb-beat 1.6s ease-in-out .9s infinite}
#womb-splash .wn{font-weight:800;font-size:min(9vmin,56px);letter-spacing:.32em;margin-right:-.32em;animation:womb-up .8s ease .25s both}
#womb-splash .wt{font-size:min(2.6vmin,14px);letter-spacing:.28em;text-transform:uppercase;color:#9a8aa3;animation:womb-up .8s ease .45s both}
#womb-splash .wt b{color:#ff8fb0;font-weight:600}
@keyframes womb-in{from{transform:scale(.3);opacity:0}to{transform:scale(1);opacity:1}}
@keyframes womb-up{from{transform:translateY(12px);opacity:0}to{transform:none;opacity:1}}
@keyframes womb-beat{50%{transform:scale(1.06);box-shadow:0 0 80px #e4577ccc,0 0 180px #e4577c55}}`;

export function installBrand() {
  if (typeof document === 'undefined' || window.__wombBrand) return;
  window.__wombBrand = true;
  const show = () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    const el = document.createElement('div');
    el.id = 'womb-splash';
    el.setAttribute('aria-label', 'Feito com WOMB');
    el.innerHTML = '<div class="wo"></div><div class="wn">WOMB</div><div class="wt">feito com <b>WOMB</b> engine</div>';
    (document.head || document.documentElement).appendChild(style);
    (document.body || document.documentElement).appendChild(el);
    const hold = inEditor ? 900 : 2200;
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => { el.remove(); style.remove(); }, 700);
    }, hold);
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
}
