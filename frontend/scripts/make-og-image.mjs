// Erzeugt public/og-image.png (1200×630) und public/apple-touch-icon.png (180×180).
// Farben kommen aus denselben OKLCH-Tokens wie styles.css (fester Farbton je Familie),
// flache Flächen, keine Verläufe. Aufruf: npm run og-image
import { Resvg } from '@resvg/resvg-js';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

function oklch(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const enc = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  return '#' + lin.map((x) => Math.round(Math.min(1, Math.max(0, enc(x))) * 255).toString(16).padStart(2, '0')).join('');
}

const N = 260, A = 165, W = 80;
const c = {
  bg: oklch(0.17, 0.014, N),
  card: oklch(0.21, 0.016, N),
  line: oklch(0.3, 0.02, N),
  muted: oklch(0.7, 0.02, N),
  text: oklch(0.96, 0.006, N),
  accent: oklch(0.8, 0.15, A),
  accentLight: oklch(0.88, 0.11, A),
  accentDark: oklch(0.27, 0.05, A),
  warnDark: oklch(0.28, 0.05, W),
  warn: oklch(0.84, 0.14, W),
};

const sans = "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
const mono = "'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace";

// Raster: 80 px Rand, Textspalte 80–600, Bildkarte 680–1120, oben 80, unten 550
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${c.bg}"/>

  <!-- Marke -->
  <g transform="translate(80 80)" fill="none" stroke="${c.accent}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2 12V2h10M28 2h10v10M38 28v10H28M12 38H2V28"/>
    <path d="M9 20c4-5.4 18-5.4 22 0-4 6.6-18 6.6-22 0Z"/>
  </g>
  <text x="136" y="111" font-family="${sans}" font-size="30" font-weight="700" fill="${c.text}">LipReader</text>

  <!-- Aussage -->
  <text font-family="${sans}" font-size="66" font-weight="700" fill="${c.text}" letter-spacing="-1">
    <tspan x="80" y="262">Lippenlesen aus</tspan>
    <tspan x="80" y="338">dem Kamerabild</tspan>
  </text>
  <text x="80" y="400" font-family="${sans}" font-size="28" fill="${c.muted}">Nur Bild, kein Ton – Text in Echtzeit.</text>

  <!-- Transkript-Zeile -->
  <rect x="80" y="470" width="520" height="80" rx="16" fill="${c.card}" stroke="${c.line}" stroke-width="2"/>
  <text x="104" y="519" font-family="${mono}" font-size="22" fill="${c.muted}">14:02:11</text>
  <text x="234" y="519" font-family="${sans}" font-size="26" font-weight="600" fill="${c.text}">How are you today</text>

  <!-- Kamerabild mit Gesichts-Box und Mundregion -->
  <rect x="680" y="80" width="440" height="470" rx="24" fill="${c.card}" stroke="${c.line}" stroke-width="2"/>
  <g fill="none" stroke="${c.accent}" stroke-width="4" stroke-linecap="round">
    <path d="M760 190v-30h30M1010 160h30v30M1040 440v30h-30M790 470h-30v-30"/>
  </g>
  <!-- stilisierte Augen und Nase als Landmark-Punkte -->
  <g fill="${c.muted}">
    <circle cx="845" cy="250" r="5"/><circle cx="865" cy="244" r="5"/><circle cx="885" cy="250" r="5"/>
    <circle cx="915" cy="250" r="5"/><circle cx="935" cy="244" r="5"/><circle cx="955" cy="250" r="5"/>
    <circle cx="880" cy="306" r="5"/><circle cx="900" cy="312" r="5"/><circle cx="920" cy="306" r="5"/>
  </g>
  <!-- Mundregion (96×96-Ausschnitt) -->
  <rect x="845" y="345" width="110" height="110" fill="${c.accentDark}" stroke="${c.accentLight}" stroke-width="3"/>
  <path d="M852 400c16-20 80-20 96 0-16 24-80 24-96 0Z" fill="none" stroke="${c.accentLight}" stroke-width="4" stroke-linejoin="round"/>
  <path d="M858 400h84" stroke="${c.accentLight}" stroke-width="3" stroke-linecap="round"/>
  <rect x="704" y="494" width="112" height="32" rx="8" fill="${c.bg}"/>
  <text x="720" y="516" font-family="${sans}" font-size="17" font-weight="600" fill="${c.accent}">Liest ab …</text>
</svg>`;

function render(svg, width) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: true, defaultFontFamily: 'Segoe UI' },
  });
  return resvg.render().asPng();
}

await writeFile(join(pub, 'og-image.png'), render(og, 1200));
const favicon = await readFile(join(pub, 'favicon.svg'), 'utf8');
await writeFile(join(pub, 'apple-touch-icon.png'), render(favicon, 180));
console.log('og-image.png (1200×630) und apple-touch-icon.png (180×180) erzeugt');
