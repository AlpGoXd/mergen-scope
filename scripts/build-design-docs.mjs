// Builds docs/design/design.html, a single offline reading page, from the design Markdown.
// The Markdown is the source; never edit the HTML. No dependencies: it renders only the constructs these docs use.
//   node scripts/build-design-docs.mjs          write the page
//   node scripts/build-design-docs.mjs --check  fail if the page is out of date
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../docs/design/', import.meta.url));
const output = root + 'design.html';

const read = file => readFileSync(root + file, 'utf8').replace(/\r\n/g, '\n');
const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slug = text => text.toLowerCase().replace(/[`*]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pageId = file => file === 'README.md' ? 'home' : file.replace(/\.md$/, '');

/** The sidebar comes from the index table, so a module is listed in one place. */
function navigation() {
  const groups = [{ title: '', files: ['README.md'] }];
  for (const line of read('README.md').split('\n')) {
    const row = /^\| ([^|]+?) \| (.*\.md\).*) \|$/.exec(line);
    if (!row) continue;
    const files = [...row[2].matchAll(/\]\(([^)#]+\.md)\)/g)].map(match => match[1]);
    if (files.length) groups.push({ title: row[1], files });
  }
  return groups;
}

const swatches = html => html.replace(/oklch\([\d.]+ [\d.]+ [\d.]+\)/g, colour => `<span class="chip" style="background:${colour}"></span>${colour}`);

function inline(text, file, pages) {
  return text.split(/(`[^`]*`)/).map(part => {
    if (part.startsWith('`')) return `<code>${swatches(escapeHtml(part.slice(1, -1)))}</code>`;
    return escapeHtml(part)
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => `<a href="${link(href, file, pages)}">${label}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  }).join('');
}

/** A link to another page of this document becomes a route; anything else is re-based on docs/design/. */
function link(href, file, pages) {
  if (/^[a-z]+:/i.test(href)) return href;
  const [path, anchor] = href.split('#');
  const target = path ? posix.normalize(posix.join(posix.dirname(file), path)) : file;
  if (pages.has(target)) return `#${pageId(target)}${anchor ? `:${anchor}` : ''}`;
  if (target === 'design.html') return '#home';
  if (!existsSync(root + target)) throw new Error(`${file}: broken link ${href}`);
  return anchor ? `${target}#${anchor}` : target;
}

const cells = line => line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
const listItem = line => /^( *)([-*]|\d+\.) +(.*)$/.exec(line);

function render(file, pages) {
  const lines = read(file).split('\n');
  const html = [];
  const text = value => inline(value, file, pages);
  let i = 0;
  const take = test => { const taken = []; while (i < lines.length && test(lines[i])) taken.push(lines[i++]); return taken; };

  const list = indent => {
    const tag = /\d/.test(listItem(lines[i])[2]) ? 'ol' : 'ul';
    let out = `<${tag}>`;
    while (i < lines.length) {
      const item = listItem(lines[i]);
      if (!item || item[1].length < indent) break;
      if (item[1].length > indent) { out = out.replace(/<\/li>$/, '') + list(item[1].length) + '</li>'; continue; }
      out += `<li>${text(item[3])}</li>`;
      i++;
    }
    return `${out}</${tag}>`;
  };

  while (i < lines.length) {
    const line = lines[i];
    const heading = /^(#{1,4}) +(.*)$/.exec(line);
    if (!line.trim()) i++;
    else if (heading) {
      const level = heading[1].length;
      html.push(`<h${level} id="${pageId(file)}:${slug(heading[2])}">${text(heading[2])}</h${level}>`);
      i++;
    } else if (line.startsWith('```')) {
      i++;
      const body = take(value => !value.startsWith('```'));
      i++;
      html.push(`<pre>${swatches(escapeHtml(body.join('\n')))}</pre>`);
    } else if (line.startsWith('|')) {
      const [head, , ...rows] = take(value => value.startsWith('|')).map(cells);
      const row = (values, tag) => `<tr>${values.map(value => `<${tag}>${swatches(text(value))}</${tag}>`).join('')}</tr>`;
      html.push(`<div class="table"><table><thead>${row(head, 'th')}</thead><tbody>${rows.map(values => row(values, 'td')).join('')}</tbody></table></div>`);
    } else if (line.startsWith('  ')) {
      const body = take(value => value.startsWith('  ')).map(value => value.slice(2));
      html.push(`<pre>${swatches(escapeHtml(body.join('\n')))}</pre>`);
    } else if (listItem(line)) html.push(list(listItem(line)[1].length));
    else {
      const body = [lines[i++], ...take(value => value.trim() && !/^(#|\||```| )/.test(value) && !listItem(value))];
      html.push(`<p>${swatches(text(body.join(' ')))}</p>`);
    }
  }
  return html.join('\n');
}

const STYLE = `
:root{color-scheme:light;--bg:oklch(0.975 0.004 255);--page:oklch(0.998 0.001 255);--line:oklch(0.9 0.012 255);--text:oklch(0.24 0.015 255);--muted:oklch(0.5 0.012 255);--accent:oklch(0.5 0.13 255);--fill:oklch(0.935 0.028 255);--code:oklch(0.955 0.008 255)}
:root[data-theme=dark]{color-scheme:dark;--bg:oklch(0.17 0.012 255);--page:oklch(0.205 0.014 255);--line:oklch(0.32 0.018 255);--text:oklch(0.92 0.01 255);--muted:oklch(0.72 0.014 255);--accent:oklch(0.76 0.11 255);--fill:oklch(0.3 0.045 255);--code:oklch(0.26 0.016 255)}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;grid-template-columns:264px minmax(0,1fr)}
aside{position:sticky;top:0;height:100vh;overflow:auto;padding:20px 12px;border-right:1px solid var(--line);font-size:14px;line-height:1.4}
aside header{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:0 8px 12px;font-weight:600}
button,input{font:inherit;color:inherit;background:var(--page);border:1px solid var(--line);border-radius:6px;padding:5px 9px}
button{cursor:pointer}
input{width:100%;margin-bottom:8px}
nav h2{margin:16px 8px 4px;font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}
nav a{display:block;padding:5px 8px;border-radius:6px;color:var(--text);text-decoration:none}
nav a:hover{background:var(--code)}
nav a[aria-current=page]{background:var(--fill);font-weight:600}
main{padding:32px 24px 64px}
article{max-width:780px;margin:0 auto;background:var(--page);border:1px solid var(--line);border-radius:12px;padding:40px 48px 48px}
h1{margin:0 0 16px;font-size:30px;line-height:1.25;letter-spacing:-.01em}
h2{margin:32px 0 8px;font-size:20px;line-height:1.35}
h3,h4{margin:24px 0 6px;font-size:16px}
p,ul,ol{margin:0 0 12px}
ul,ol{padding-left:22px}
li{margin:3px 0}
a{color:var(--accent)}
code,pre{font-family:"JetBrains Mono",ui-monospace,Consolas,monospace;font-size:.85em;background:var(--code);border-radius:4px}
code{padding:1px 5px;overflow-wrap:anywhere}
pre{padding:12px 14px;overflow:auto;line-height:1.7;font-size:.76em}
.table{overflow-x:auto;margin:0 0 16px}
table{width:100%;border-collapse:collapse;font-size:14.5px;line-height:1.5}
th,td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid var(--line)}
th{font-size:12px;color:var(--muted);font-weight:600}
.chip{display:inline-block;width:.95em;height:.95em;margin-right:5px;vertical-align:-.1em;border-radius:3px;border:1px solid var(--line)}
.pager{display:flex;justify-content:space-between;gap:16px;max-width:780px;margin:16px auto 0;font-size:14px}
[hidden]{display:none!important}
@media(max-width:760px){body{display:block}aside{position:static;height:auto;max-height:45vh;border-right:0;border-bottom:1px solid var(--line)}main{padding:12px}article{padding:20px}}
@media print{body{display:block}aside,.pager{display:none}article[hidden]{display:block!important}article{border:0;max-width:none;padding:0;break-before:page}}
`;

const SCRIPT = `
const articles=[...document.querySelectorAll('article')],links=[...document.querySelectorAll('nav a')],pager=document.querySelector('.pager');
function show(){
  const route=decodeURIComponent(location.hash.slice(1)),id=route.split(':')[0];
  const index=Math.max(0,articles.findIndex(a=>a.dataset.page===id));
  articles.forEach((a,i)=>a.hidden=i!==index);
  links.forEach(l=>l.toggleAttribute('aria-current',false));
  const current=links.find(l=>l.hash==='#'+articles[index].dataset.page);
  if(current)current.setAttribute('aria-current','page');
  pager.replaceChildren(...[-1,1].map(step=>{
    const other=articles[index+step],el=document.createElement(other?'a':'span');
    if(other){el.href='#'+other.dataset.page;const name=other.querySelector('h1').textContent;el.textContent=step<0?'← '+name:name+' →';}
    return el;
  }));
  const heading=route.includes(':')&&document.getElementById(route);
  if(heading)heading.scrollIntoView();else scrollTo(0,0);
}
addEventListener('hashchange',show);
document.querySelector('input').addEventListener('input',event=>{
  const term=event.target.value.trim().toLowerCase();
  links.forEach(l=>{const a=articles.find(x=>'#'+x.dataset.page===l.hash);l.hidden=!!term&&!a.textContent.toLowerCase().includes(term);});
  document.querySelectorAll('nav section').forEach(s=>s.hidden=!s.querySelector('a:not([hidden])'));
});
const media=matchMedia('(prefers-color-scheme: dark)');
let theme=null;try{theme=localStorage.getItem('mergen-design-theme')}catch{}
const paint=()=>document.documentElement.dataset.theme=theme||(media.matches?'dark':'light');
media.addEventListener('change',paint);paint();
document.querySelector('button').addEventListener('click',()=>{
  theme=document.documentElement.dataset.theme==='dark'?'light':'dark';
  try{localStorage.setItem('mergen-design-theme',theme)}catch{}
  paint();
});
show();
`;

function build() {
  const groups = navigation();
  const pages = new Set(groups.flatMap(group => group.files));
  const titles = new Map([...pages].map(file => [file, file === 'README.md' ? 'Overview' : /^# (.*)$/m.exec(read(file))[1]]));
  const nav = groups.map(group => `<section>${group.title ? `<h2>${escapeHtml(group.title)}</h2>` : ''}${group.files.map(file => `<a href="#${pageId(file)}">${escapeHtml(titles.get(file))}</a>`).join('')}</section>`).join('\n');
  const body = [...pages].map(file => `<article data-page="${pageId(file)}">\n${render(file, pages)}\n</article>`).join('\n');
  return `<!DOCTYPE html>
<!-- Generated from the Markdown in docs/design by scripts/build-design-docs.mjs. Do not edit. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mergen Scope design</title>
<style>${STYLE}</style>
</head>
<body>
<aside>
<header><span>Mergen Scope design</span><button type="button" aria-label="Switch light or dark">◐</button></header>
<input type="search" placeholder="Search" aria-label="Search the design docs">
<nav>
${nav}
</nav>
</aside>
<main>
${body}
<div class="pager"></div>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

const page = build();
if (process.argv.includes('--check')) {
  if (!existsSync(output) || read('design.html') !== page) {
    console.error('docs/design/design.html is out of date: run node scripts/build-design-docs.mjs');
    process.exit(1);
  }
} else {
  writeFileSync(output, page);
  console.log(`wrote ${output}`);
}
