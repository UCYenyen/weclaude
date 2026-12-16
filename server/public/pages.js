// Helpers for the server-rendered pages (sign-in, projects, settings): show or hide a password,
// copy a command, and confirm a form that undoes something.
for (const b of document.querySelectorAll('[data-toggle-password]')) {
  b.addEventListener('click', () => {
    const input = document.getElementById(b.dataset.togglePassword);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    const label = show ? 'Hide password' : 'Show password';
    b.setAttribute('aria-pressed', String(show));
    b.setAttribute('aria-label', label);
    b.title = label;
    const end = input.value.length;
    input.focus({ preventScroll: true });
    try { input.setSelectionRange(end, end); } catch {}
  });
}
// Hide passwords again before the form leaves, so a shown password is not kept in the page on Back.
for (const f of document.querySelectorAll('form')) {
  f.addEventListener('submit', (e) => {
    if (f.dataset.confirm && !confirm(f.dataset.confirm)) { e.preventDefault(); return; }
    for (const b of f.querySelectorAll('[data-toggle-password][aria-pressed="true"]')) b.click();
  });
}
for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    const text = document.getElementById(b.dataset.copy).innerText.trim();
    const label = b.querySelector('span');
    try { await navigator.clipboard.writeText(text); label.textContent = 'Copied'; }
    catch { label.textContent = 'Select and copy'; }
    b.classList.add('done');
    setTimeout(() => { label.textContent = 'Copy'; b.classList.remove('done'); }, 1800);
  });
}
