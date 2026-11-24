#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ensureDir, parseArgs } from "./lib/ffmpeg.mjs";
import { findFrameFile } from "./lib/timeline.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/make_cards.mjs --project <项目目录> [选项]

无图像能力时的保底：按分镜生成排版信息卡到 05_assets/frames/<shot_id>.png。
这是图形排版，不是写实画面，不能替代人物表演与空间关系。

  --board <路径>   分镜文件，默认 04_storyboard/storyboard.json
  --out <目录>     输出目录，默认 05_assets/frames
  --width/--height 画幅，默认读分镜与项目配置
  --theme <名称>   配色主题，默认 dark
  --base/--accent  覆盖底色与强调色
  --force          已有信息卡也重新生成`);
  process.exit(0);
}
const project = path.resolve(args.project || ".");
const boardFile = path.resolve(project, args.board || "04_storyboard/storyboard.json");
const outDir = path.resolve(project, args.out || "05_assets/frames");

if (!fs.existsSync(boardFile)) {
  console.error(`找不到分镜文件：${boardFile}`);
  console.error("先运行：node scripts/new_project.mjs --dir <项目> --title <片名>");
  process.exit(1);
}

const board = JSON.parse(fs.readFileSync(boardFile, "utf8").replace(/^\uFEFF/, ""));
const shots = (Array.isArray(board) ? board : board.shots) || [];
if (shots.length === 0) {
  console.error("storyboard.json 没有镜头，无法生成信息卡。");
  process.exit(1);
}

const projectFile = path.join(project, "00_producer/project.json");
const config = fs.existsSync(projectFile)
  ? JSON.parse(fs.readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""))
  : {};
const bibleFile = path.join(project, "03_direction/visual-bible.json");
const bible = fs.existsSync(bibleFile)
  ? JSON.parse(fs.readFileSync(bibleFile, "utf8").replace(/^\uFEFF/, ""))
  : {};

const width = Number(args.width || board.width || config.width || 1080);
const height = Number(args.height || board.height || config.height || 1920);
const theme = String(args.theme || "dark");
const force = Boolean(args.force);

function shortTitle(shot) {
  const explicit = shot.card?.title || shot.card_title;
  if (explicit) return String(explicit);
  const source = String(shot.subtitle || shot.action || shot.start_state || shot.shot_id || "").trim();
  if (!source) return shot.shot_id || "无题";
  const first = source.split(/[，。！？；：,.!?;:]/)[0].trim() || source;
  if (first.length <= 14) return first;
  return `${first.slice(0, 13)}…`;
}

function kicker(shot, index) {
  if (shot.card?.kicker) return String(shot.card.kicker);
  const scene = shot.scene_id ? String(shot.scene_id) : "";
  const size = shot.shot_size ? String(shot.shot_size) : "";
  const beat = shot.beat_id ? String(shot.beat_id) : "";
  const parts = [beat, scene, size].filter(Boolean);
  return parts.length ? parts.join("  ·  ") : `SHOT ${String(index + 1).padStart(2, "0")}`;
}

function footer(shot) {
  if (shot.card?.footer) return String(shot.card.footer);
  const character = Array.isArray(shot.characters) && shot.characters.length
    ? shot.characters.join(" / ")
    : "";
  const action = String(shot.action || "").trim();
  return [character, action].filter(Boolean).join("  ·  ");
}

const paletteSource = bible.style?.palette;
const palette = (Array.isArray(paletteSource) ? paletteSource : String(paletteSource || "").split(/[、,，;；/\s]+/))
  .filter((value) => /^#?[0-9a-f]{6}$/i.test(String(value)));
const accent = String(args.accent || palette[1] || (theme === "light" ? "#8A6A3B" : "#C9A227")).replace(/^#/, "");
const base = String(args.base || palette[0] || (theme === "light" ? "#EFE9DD" : "#14161A")).replace(/^#/, "");

const cards = shots.map((shot, index) => {
  const id = String(shot.shot_id || `S${String(index + 1).padStart(3, "0")}`);
  const declared = shot.source || shot.frame || shot.video;
  const hasExternalSource = declared ? fs.existsSync(path.resolve(project, declared)) : false;
  const existingFrame = hasExternalSource ? null : findFrameFile(project, id);
  const hasClip = ["mp4", "mov", "webm", "mkv"].some((ext) =>
    fs.existsSync(path.join(project, "06_video/clips", `${id}.${ext}`)),
  );
  return {
    id,
    file: path.join(outDir, `${id}.png`),
    hasExternalSource: hasExternalSource || Boolean(existingFrame),
    hasClip,
    index: index + 1,
    title: shortTitle(shot),
    kicker: kicker(shot, index),
    footer: footer(shot),
  };
});

ensureDir(outDir);
const workDir = path.join(project, "05_assets/_cards");
ensureDir(workDir);

const pending = cards.filter(
  (card) => !card.hasExternalSource && !card.hasClip && (force || !fs.existsSync(card.file)),
);
if (pending.length === 0) {
  console.log(`全部 ${cards.length} 个镜头已有首帧/片段或信息卡，未生成。需要重画请加 --force`);
  process.exit(0);
}

const payloadFile = path.join(workDir, "cards.json");
const scriptFile = path.join(workDir, "make_cards.ps1");
fs.writeFileSync(
  payloadFile,
  JSON.stringify({ width, height, theme, accent, base, cards: pending }, null, 2),
  "utf8",
);

const ps = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$raw = Get-Content -Raw -Encoding UTF8 $env:CARD_PAYLOAD
$payload = $raw | ConvertFrom-Json
$cards = @($payload.cards)
$w = [int]$payload.width
$h = [int]$payload.height
$dark = $payload.theme -ne 'light'

function HexColor([string]$hex, [int]$alpha = 255) {
  $hex = $hex.TrimStart('#')
  return [System.Drawing.Color]::FromArgb(
    $alpha,
    [Convert]::ToInt32($hex.Substring(0, 2), 16),
    [Convert]::ToInt32($hex.Substring(2, 2), 16),
    [Convert]::ToInt32($hex.Substring(4, 2), 16)
  )
}

$accent = HexColor $payload.accent
$base = HexColor $payload.base

$fontFile = 'C:\Windows\Fonts\msyhbd.ttc'
$regularFile = 'C:\Windows\Fonts\msyh.ttc'
$private = New-Object System.Drawing.Text.PrivateFontCollection
if (Test-Path $fontFile) { $private.AddFontFile($fontFile) } else { $private.AddFontFile($regularFile) }
$boldFamily = $private.Families[0]
$regular = New-Object System.Drawing.Text.PrivateFontCollection
$regular.AddFontFile($regularFile)
$regularFamily = $regular.Families[0]

function New-Font($family, [float]$size, [bool]$isBold) {
  $style = if ($isBold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  return New-Object System.Drawing.Font($family, $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
}

function Wrap-Text($g, [string]$text, $font, [float]$maxWidth) {
  $lines = @()
  foreach ($paragraph in ($text -split "\r?\n")) {
    if ($paragraph -eq '') { $lines += ''; continue }
    $line = ''
    foreach ($ch in $paragraph.ToCharArray()) {
      $candidate = $line + $ch
      if ($g.MeasureString($candidate, $font).Width -gt $maxWidth -and $line.Length -gt 0) {
        $lines += $line
        $line = [string]$ch
      } else {
        $line = $candidate
      }
    }
    if ($line.Length -gt 0) { $lines += $line }
  }
  return $lines
}

function Fit-Title($g, [string]$text, $family, [float]$maxWidth, [float]$startSize, [int]$maxLines) {
  $size = $startSize
  while ($size -ge 44) {
    $font = New-Font $family $size $true
    $lines = Wrap-Text $g $text $font $maxWidth
    if ($lines.Count -gt 1 -and $lines.Count -le $maxLines) {
      $joined = ($lines -join '')
      if ($joined.Length -le 24) {
        $perLine = [Math]::Ceiling($joined.Length / $lines.Count)
        $balanced = @()
        for ($i = 0; $i -lt $joined.Length; $i += $perLine) {
          $balanced += $joined.Substring($i, [Math]::Min($perLine, $joined.Length - $i))
        }
        $widest = 0
        foreach ($line in $balanced) {
          $measure = $g.MeasureString($line, $font).Width
          if ($measure -gt $widest) { $widest = $measure }
        }
        if ($widest -le $maxWidth) { $lines = $balanced }
      }
    }
    $widest = 0
    foreach ($line in $lines) {
      $measure = $g.MeasureString($line, $font).Width
      if ($measure -gt $widest) { $widest = $measure }
    }
    if ($lines.Count -le $maxLines -and $widest -le $maxWidth) {
      return [pscustomobject]@{ font = $font; lines = $lines; size = $size }
    }
    $font.Dispose()
    $size -= 6
  }
  $font = New-Font $family 44 $true
  return [pscustomobject]@{ font = $font; lines = (Wrap-Text $g $text $font $maxWidth); size = 44 }
}

foreach ($card in $cards) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.InterpolationMode = 'HighQualityBicubic'

  $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
  $top = if ($dark) { [System.Drawing.Color]::FromArgb(255, [Math]::Min(255, $base.R + 6), [Math]::Min(255, $base.G + 7), [Math]::Min(255, $base.B + 10)) } else { [System.Drawing.Color]::FromArgb(255, $base.R, $base.G, $base.B) }
  $bottom = if ($dark) { [System.Drawing.Color]::FromArgb(255, [Math]::Min(255, [int]($base.R * 0.45 + $accent.R * 0.12)), [Math]::Min(255, [int]($base.G * 0.45 + $accent.G * 0.10)), [Math]::Min(255, [int]($base.B * 0.45 + $accent.B * 0.08))) } else { [System.Drawing.Color]::FromArgb(255, [Math]::Max(0, $base.R - 14), [Math]::Max(0, $base.G - 16), [Math]::Max(0, $base.B - 20)) }
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $top, $bottom, 90)
  $g.FillRectangle($brush, $rect)
  $brush.Dispose()

  $seed = 0
  foreach ($ch in $card.id.ToCharArray()) { $seed = ($seed * 31 + [int][char]$ch) % 9973 }
  $cx = [int]($w * (0.25 + (($seed % 50) / 100.0)))
  $cy = [int]($h * (0.30 + ((($seed / 7) % 25) / 100.0)))
  $radius = [int]($w * (0.46 + (($seed % 17) / 100.0)))
  $halo = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(12, $accent.R, $accent.G, $accent.B))
  $g.FillEllipse($halo, ($cx - $radius), ($cy - $radius), ($radius * 2), ($radius * 2))
  $halo.Dispose()
  $ring = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(18, $accent.R, $accent.G, $accent.B), 2)
  $g.DrawEllipse($ring, ($cx - $radius), ($cy - $radius), ($radius * 2), ($radius * 2))
  $ring.Dispose()

  $ink = if ($dark) { [System.Drawing.Color]::White } else { [System.Drawing.Color]::FromArgb(255, 24, 22, 20) }
  $muted = if ($dark) { [System.Drawing.Color]::FromArgb(255, 190, 184, 172) } else { [System.Drawing.Color]::FromArgb(255, 92, 84, 74) }
  $rulePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, $accent.R, $accent.G, $accent.B), 3)

  $gutter = [int]($w * 0.10)
  $indexFont = New-Font $regularFamily ($w * 0.10) $true
  $indexBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(46, $accent.R, $accent.G, $accent.B))
  $indexText = ([string]$card.index).PadLeft(2, '0')
  $indexSize = $g.MeasureString($indexText, $indexFont)
  $g.DrawString($indexText, $indexFont, $indexBrush, ($w - $gutter - $indexSize.Width), ([int]($h * 0.10)))

  $kickerFont = New-Font $regularFamily ($w * 0.030) $false
  $kickerBrush = New-Object System.Drawing.SolidBrush($muted)
  $g.DrawString([string]($card.kicker), $kickerFont, $kickerBrush, $gutter, ([int]($h * 0.395)))
  $g.DrawLine($rulePen, $gutter, ([int]($h * 0.443)), ($gutter + [int]($w * 0.12)), ([int]($h * 0.443)))

  $maxWidth = $w - ($gutter * 2)
  $fit = Fit-Title $g ([string]($card.title)) $boldFamily $maxWidth ($w * 0.085) 2
  $lineHeight = $fit.size * 1.32
  $blockHeight = $lineHeight * $fit.lines.Count
  $startY = [int]($h * 0.50 - $blockHeight / 2)
  $titleBrush = New-Object System.Drawing.SolidBrush($ink)
  $y = $startY
  foreach ($line in $fit.lines) {
    $g.DrawString($line, $fit.font, $titleBrush, $gutter, $y)
    $y += $lineHeight
  }

  $maskTop = [System.Drawing.Color]::FromArgb(0, 0, 0, 0)
  $maskBottom = [System.Drawing.Color]::FromArgb(110, 0, 0, 0)
  $maskRect = New-Object System.Drawing.Rectangle(0, [int]($h * 0.62), $w, [int]($h * 0.38))
  $maskBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($maskRect, $maskTop, $maskBottom, 90)
  $g.FillRectangle($maskBrush, $maskRect)
  $maskBrush.Dispose()

  if ($card.footer) {
    $footerFont = New-Font $regularFamily ($w * 0.024) $false
    $footerBrush = New-Object System.Drawing.SolidBrush($muted)
    $footerLines = Wrap-Text $g ([string]($card.footer)) $footerFont $maxWidth
    $fy = [int]($h * 0.72)
    foreach ($line in ($footerLines | Select-Object -First 2)) {
      $g.DrawString($line, $footerFont, $footerBrush, $gutter, $fy)
      $fy += [int]($w * 0.038)
    }
    $footerFont.Dispose()
    $footerBrush.Dispose()
  }

  $bmp.Save($card.file, [System.Drawing.Imaging.ImageFormat]::Png)

  $maskBrush = $null
  $rulePen.Dispose(); $indexFont.Dispose(); $indexBrush.Dispose(); $kickerFont.Dispose(); $kickerBrush.Dispose()
  $fit.font.Dispose(); $titleBrush.Dispose()
  $g.Dispose(); $bmp.Dispose()
}

Write-Output "cards=$($cards.Count)"
`;

fs.writeFileSync(scriptFile, `\uFEFF${ps}`, "utf8");

const result = spawnSync(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, CARD_PAYLOAD: payloadFile },
  },
);

if (result.status !== 0) {
  console.error(result.stderr || result.stdout);
  process.exit(1);
}

const missing = pending.filter((card) => !fs.existsSync(card.file));
if (missing.length) {
  console.error(`以下信息卡未生成：\n- ${missing.map((card) => card.file).join("\n- ")}`);
  process.exit(1);
}

const manifest = {
  generated_at: new Date().toISOString(),
  engine: "System.Drawing (PowerShell)",
  theme,
  width,
  height,
  cards: cards.map((card) => ({
    shot_id: card.id,
    file: path.relative(project, card.file).replaceAll("\\", "/"),
    generated: pending.some((item) => item.id === card.id),
    title: card.title,
    kicker: card.kicker,
  })),
};
fs.writeFileSync(
  path.join(project, "05_assets/card-manifest.json"),
  JSON.stringify(manifest, null, 2),
  "utf8",
);

const skipped = cards.length - pending.length;
console.log(`已生成 ${pending.length} 张信息卡（共 ${cards.length} 个镜头${skipped ? `，跳过 ${skipped} 个已有素材` : ""}）→ ${outDir}`);
console.log("这些是纯排版信息卡，不含人物画面；需要写实首帧时仍应使用 imagegen。");
