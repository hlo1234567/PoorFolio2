// 打包 Windows 免安裝版: release/PoorFolio/ (含 Node 執行檔、網頁、伺服器) 與 release/PoorFolio-Windows.zip
// 用法: npm run package:win   (需在 Windows 上執行, 會把目前這台電腦的 node.exe 一起放進去)
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, 'release', 'PoorFolio');
const APP = join(OUT, 'app');
const PORT = 3939; // 避開開發用的 3001 / 5173
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

if (process.platform !== 'win32') throw new Error('請在 Windows 上執行 (要打包 Windows 版的 node.exe)');

console.log('1/5 建置網頁 (tsc + vite build)…');
execSync('npm run build', { stdio: 'inherit' });

console.log('2/5 清空 release/PoorFolio…');
rmSync(join(ROOT, 'release'), { recursive: true, force: true });
mkdirSync(APP, { recursive: true });

console.log('3/5 打包伺服器 (含 express) 成單一檔案…');
await build({
  entryPoints: [join(ROOT, 'server', 'index.js')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: join(APP, 'server.mjs'),
  // express 的相依套件用了 require(), ESM 打包時要補上 require
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
cpSync(join(ROOT, 'dist'), join(APP, 'web'), { recursive: true });
cpSync(process.execPath, join(APP, 'node.exe'));

console.log('4/5 產生啟動檔與說明…');
mkdirSync(join(OUT, 'strategies'));
writeFileSync(join(OUT, 'strategies', '把策略檔放在這裡.txt'), Buffer.from('\ufeff' + crlf('把別人匯出的策略檔 (.json) 放進這個資料夾，再打開 PoorFolio，就會自動出現在策略清單裡。\n'), 'utf8'));
// 注意: .bat 內容只能用英文 (cmd 解析 UTF-8 中文會出錯); 中文訊息都由 node 印出
const LAUNCHER = '開啟 PoorFolio.bat';
writeFileSync(
  join(OUT, LAUNCHER),
  crlf(`@echo off
cd /d "%~dp0app"
set API_PORT=${PORT}
"%~dp0app\\node.exe" "%~dp0app\\server.mjs" --open
if errorlevel 1 pause
`),
);
writeFileSync(
  join(APP, 'shortcut.mjs'),
  `import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, ${JSON.stringify(LAUNCHER)});
const ps = "$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'PoorFolio.lnk')); $s.TargetPath=$env:PF_TARGET; $s.WorkingDirectory=$env:PF_ROOT; $s.IconLocation=(Join-Path $env:SystemRoot 'System32\\\\shell32.dll')+',13'; $s.Save()";
try {
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { env: { ...process.env, PF_TARGET: target, PF_ROOT: root }, stdio: 'inherit' });
  console.log('\\n  桌面上已經建立「PoorFolio」捷徑，以後點兩下那個捷徑就能打開。\\n');
} catch (e) {
  console.log('\\n  建立捷徑失敗: ' + e.message + '\\n  可以改成: 在「開啟 PoorFolio」上按右鍵 → 傳送到 → 桌面 (建立捷徑)。\\n');
}
`,
);
writeFileSync(
  join(OUT, '建立桌面捷徑.bat'),
  crlf(`@echo off
"%~dp0app\\node.exe" "%~dp0app\\shortcut.mjs"
pause
`),
);
writeFileSync(
  join(OUT, '使用說明.txt'),
  Buffer.from(
    '\ufeff' +
      crlf(`PoorFolio 使用說明
==================

【第一次使用】
1. 把整個 PoorFolio 資料夾放到固定的位置，例如「文件」裡面。
   (不要直接在壓縮檔裡面點開，要先「解壓縮全部」)
2. 點兩下「建立桌面捷徑.bat」，桌面會出現「PoorFolio」捷徑。
   之後就不用再進這個資料夾了。

   ※ 如果 Windows 跳出藍色視窗「Windows 已保護您的電腦」：
     按「其他資訊」→「仍要執行」即可。

【每次使用】
1. 點兩下桌面上的「PoorFolio」。
2. 會出現一個黑色視窗，接著瀏覽器會自動打開 PoorFolio。
3. 使用期間不要關閉黑色視窗（可以把它縮到最小）。
4. 用完後，關掉瀏覽器和黑色視窗就好。

【使用別人給的策略】
1. 把收到的策略檔 (檔名結尾是 .json) 放進這裡的 strategies 資料夾。
2. 打開 PoorFolio（已經開著的話，按 F5 重新整理），策略就會出現在清單裡。
   也可以直接把檔案拖進 PoorFolio 的畫面。

【修改策略】
- 修改後要按藍色的「儲存」才會保留；不想要就按「策略選單」裡的「放棄修改」。忘了存也沒關係，換策略或關閉時會提醒你。
- 要把策略給別人，按「策略選單」裡的「匯出」。

【看圖】
- 把滑鼠移到圖上的買賣標記，會顯示是第幾筆交易；點一下會打開交易明細。
- 圖上只會顯示目前策略用到的指標。想看自己選的指標，
  就在上方「ƒx 指標」裡取消「只顯示策略用到的指標」。
- 想看同一個策略用在另一檔股票的結果，按上方的「＋ 比較」。

【更新成新版】
- 先關掉黑色視窗，再用新的 PoorFolio 資料夾蓋掉舊的，放在同一個位置。
  原本的策略會保留 (請用同一個瀏覽器開啟)。

【常見問題】
- 瀏覽器沒有自動打開：
  打開 Chrome 或 Edge，在網址列輸入 http://localhost:${PORT}
- 畫面顯示「載入資料失敗」：
  請確認電腦有連上網路 (股價資料是從網路即時抓的)。
- 自己建立的策略存在哪裡？
  存在這台電腦的瀏覽器裡。換瀏覽器、或清除瀏覽器資料，策略會不見。
  請固定用同一個瀏覽器開啟。
- 不小心刪掉內建策略：在「策略選單」按「還原內建策略」。

本程式只供研究參考，回測結果不代表未來績效。
`),
    'utf8',
  ),
);

console.log('5/5 壓縮成 zip…');
const zip = join(ROOT, 'release', 'PoorFolio-Windows.zip');
execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${OUT}' -DestinationPath '${zip}' -Force"`, { stdio: 'inherit' });
if (!existsSync(zip)) throw new Error('zip 沒有產生');
console.log(`\n完成: ${zip}`);
