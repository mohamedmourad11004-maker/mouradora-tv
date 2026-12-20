(() => {
  const btn = document.getElementById('language');
  if (!btn) return;

  const label = btn.querySelector('span');
  const nodes = [...document.querySelectorAll('[data-en]')];
  nodes.forEach((el) => {
    el.dataset.ar = el.textContent.trim();
  });

  function applyLang(lang) {
    const isEn = lang === 'en';
    document.documentElement.lang = isEn ? 'en' : 'ar';
    document.documentElement.dir = isEn ? 'ltr' : 'rtl';
    btn.setAttribute('lang', isEn ? 'ar' : 'en');
    if (label) label.textContent = isEn ? 'العربية' : 'English';
    nodes.forEach((el) => {
      el.textContent = isEn ? el.dataset.en : el.dataset.ar;
    });
    try {
      localStorage.setItem('mouradora_lang', lang);
    } catch {}
  }

  let current = 'ar';
  try {
    current = localStorage.getItem('mouradora_lang') || 'ar';
  } catch {}
  applyLang(current);

  btn.addEventListener('click', () => {
    current = current === 'ar' ? 'en' : 'ar';
    applyLang(current);
  });
})();
