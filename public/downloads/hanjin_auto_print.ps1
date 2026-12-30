# NOID-B: Hanjin n-Focus auto print helper (v1)
# Does what you do by hand: new print screen -> Coupang [fixed] form -> upload newest invoice xlsx
# -> freight type S for all -> web instant print -> "print directly" (the OK dialog is handled by hanjin_ok_watcher).
# Needs the dedicated Hanjin Chrome started with the debug port (hanjin_print_chrome_debug_setup.cmd) and logged in.
param([switch]$DryRun, [switch]$DetailOnly, [int]$Port = 9333)
$ErrorActionPreference = 'Stop'
$log = Join-Path $PSScriptRoot 'hanjin_auto_print.log'
function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Host $line
  try { [IO.File]::AppendAllText($log, $line + "`r`n", [Text.Encoding]::UTF8) } catch {}
  try { [IO.File]::AppendAllText('G:\내 드라이브\쿠팡외발주관리\도매꾹\한진자동출력로그.txt', (Get-Date -Format 'MM-dd ') + $line + "`r`n", [Text.Encoding]::UTF8) } catch {}
}
function Notify($text) {
  if ($DryRun) { return }
  if ($mode -eq 'dome') { return }
  try { [void](New-Object -ComObject WScript.Shell).Popup($text, 10, 'NOID-B 한진 자동 출력', 64) } catch {}
}
# --- SEWOO 180-degree rotation for Coupang invoices only ---
# The driver has no scriptable 180 option, so both printer states are saved once from the driver's own dialog
# and switched per print (per-user setting, no administrator needed).
$Printer = 'SEWOO Label Printer'
$PrefDir = Join-Path $env:LOCALAPPDATA 'NoidbHanjin'
$NormalDat = Join-Path $PrefDir 'sewoo_normal.dat'
$TurnedDat = Join-Path $PrefDir 'sewoo_180.dat'
$script:rotated = $false
function PrintUi($line) { Start-Process rundll32.exe -ArgumentList ('printui.dll,PrintUIEntry ' + $line) -Wait }
function Ask($text) { [void](New-Object -ComObject WScript.Shell).Popup($text, 0, 'NOID-B 송장 방향 설정 (처음 한 번)', 64 + 4096) }
function Save-Pref($path) { PrintUi ('/Ss /n "{0}" /a "{1}"' -f $Printer, $path) }
function Load-Pref($path) { PrintUi ('/Sr /n "{0}" /a "{1}" u' -f $Printer, $path) }
function Setup-Rotation {
  if ((Test-Path $NormalDat) -and (Test-Path $TurnedDat)) { return }
  if (-not (Test-Path $PrefDir)) { [void](New-Item -ItemType Directory -Path $PrefDir) }
  Ask "송장 방향을 처음 한 번만 저장합니다.`n확인을 누르면 프린터 설정 창이 열립니다(안 보이면 작업 표시줄 확인).`n`n첫 번째 창: 180도 회전을 '켜고' 확인을 눌러 주세요."
  PrintUi ('/e /n "{0}"' -f $Printer)
  Save-Pref ($TurnedDat + '.new')
  Ask "두 번째 창: 180도 회전을 '끄고'(원래대로) 확인을 눌러 주세요."
  PrintUi ('/e /n "{0}"' -f $Printer)
  Save-Pref ($NormalDat + '.new')
  $a = [Convert]::ToBase64String([IO.File]::ReadAllBytes($TurnedDat + '.new'))
  $b = [Convert]::ToBase64String([IO.File]::ReadAllBytes($NormalDat + '.new'))
  if ($a -eq $b) {
    Remove-Item ($TurnedDat + '.new'), ($NormalDat + '.new') -Force
    throw "두 설정이 같아서 저장하지 않았습니다. 송장은 출력되지 않았습니다. 버튼을 다시 눌러 180도를 켜고/끄고 해 주세요."
  }
  Move-Item ($TurnedDat + '.new') $TurnedDat -Force
  Move-Item ($NormalDat + '.new') $NormalDat -Force
  Log 'rotation settings saved'
}
function Set-Turned { Load-Pref $TurnedDat; $script:rotated = $true; Log 'printer: 180' }
function Set-Normal {
  if (Test-Path $NormalDat) { Load-Pref $NormalDat; Log 'printer: normal' }
  $script:rotated = $false
}

$created = $false
$mutex = New-Object Threading.Mutex($true, 'NoidbHanjinAutoPrint', [ref]$created)
if (-not $created) { Log 'already running: skip'; exit }
$InvoiceDir = 'G:\내 드라이브\쿠팡데이터\한진택배 송장파일'
$MaxAgeHours = 3

try {
  Log ("=== start (DryRun={0}) ===" -f $DryRun)
  # make sure the OK-button watcher for the Windows print dialog is running (single instance, downloaded fresh)
  try {
    $wd = Join-Path $env:LOCALAPPDATA 'NoidbHanjin'
    $wf = Join-Path $wd 'hanjin_ok_watcher.ps1'
    try { Invoke-WebRequest -UseBasicParsing 'https://noidb-os.vercel.app/downloads/hanjin_ok_watcher.ps1' -OutFile ($wf + '.new') -TimeoutSec 15; if ((Get-Item ($wf + '.new')).Length -gt 1000) { Move-Item ($wf + '.new') $wf -Force } } catch {}
    if (Test-Path $wf) { Start-Process powershell.exe -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$wf) -WindowStyle Hidden; Log 'ok watcher started' }
  } catch { Log ('watcher start failed: ' + $_.Exception.Message) }

  # 1) newest invoice upload file (safety: must be recent). Coupang file or Domeggook file: the newer one wins.
  $DomeDir = 'G:\내 드라이브\쿠팡외발주관리\도매꾹'
  $file = Get-ChildItem -LiteralPath $InvoiceDir -Filter '한진택배_업로드_*.xlsx' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $domeFile = Get-ChildItem -LiteralPath $DomeDir -Filter '한진택배_업로드_도매꾹_*.xlsx' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $mode = 'coupang'
  if ($domeFile -and (-not $file -or $domeFile.LastWriteTime -gt $file.LastWriteTime)) { $file = $domeFile; $mode = 'dome' }
  if (-not $file) { throw "송장 파일을 찾지 못했습니다: $InvoiceDir" }
  $ageH = ((Get-Date) - $file.LastWriteTime).TotalHours
  Log ("invoice file: {0} mode={1} ({2:N1}h old)" -f $file.Name, $mode, $ageH)
  if ($ageH -gt $MaxAgeHours) { throw ("가장 최근 송장 파일이 {0:N0}시간 전 것입니다. 사이트에서 '송장파일 생성'을 먼저 해 주세요." -f $ageH) }
  $formName = if ($mode -eq 'dome') { '한진-기본' } else { '쿠팡 [고정형]' }
  $tmp = Join-Path $env:TEMP 'noidb_hanjin_upload.xlsx'
  Copy-Item -LiteralPath $file.FullName -Destination $tmp -Force

  # make sure the printer is not left turned by an interrupted run, then ask for the two settings if missing
  if (-not $DryRun -and -not $DetailOnly) {
    Set-Normal
    if ($mode -eq 'coupang') { Setup-Rotation }
  }

  # 2) connect to the dedicated Chrome (debug port)
  $tabs = $null
  try { $tabs = Invoke-RestMethod ("http://127.0.0.1:{0}/json" -f $Port) -TimeoutSec 3 } catch {}
  if (-not $tabs) {
    Log "전용 크롬이 꺼져 있어 엽니다."
    try { Start-Process 'hanjinprint:open' } catch { throw "한진 전용 크롬을 열지 못했습니다. 설정 파일(hanjin-auto-setup.cmd)을 한 번 실행해 주세요." }
    for ($i = 0; $i -lt 40; $i++) {
      Start-Sleep -Seconds 1
      try { $tabs = Invoke-RestMethod ("http://127.0.0.1:{0}/json" -f $Port) -TimeoutSec 2; break } catch {}
    }
    if (-not $tabs) { throw "한진 전용 크롬(디버그 포트 $Port)에 연결하지 못했습니다. 설정 파일(hanjin-auto-setup.cmd)을 한 번 실행해 주세요." }
  }
  $tab = $null
  for ($i = 0; $i -lt 20 -and -not $tab; $i++) {
    $tabs = Invoke-RestMethod ("http://127.0.0.1:{0}/json" -f $Port) -TimeoutSec 3
    $tab = $tabs | Where-Object { $_.type -eq 'page' -and $_.url -like '*focus.hanjin.com*' } | Select-Object -First 1
    if (-not $tab) { Start-Sleep -Seconds 1 }
  }
  if (-not $tab) { throw "한진 화면(focus.hanjin.com) 탭이 없습니다. 전용 크롬에서 한진에 로그인해 주세요." }
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $ws.ConnectAsync([Uri]$tab.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait()
  $script:id = 0

  function Recv {
    $cts = New-Object Threading.CancellationTokenSource (60000)
    $buf = New-Object byte[] 65536
    $ms = New-Object IO.MemoryStream
    do {
      $r = $ws.ReceiveAsync([ArraySegment[byte]]::new($buf), $cts.Token).Result
      $ms.Write($buf, 0, $r.Count)
    } while (-not $r.EndOfMessage)
    [Text.Encoding]::UTF8.GetString($ms.ToArray())
  }
  function Cdp($method, $params) {
    $script:id++
    $my = $script:id
    $msg = @{ id = $my; method = $method; params = $params } | ConvertTo-Json -Depth 10 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
    $ws.SendAsync([ArraySegment[byte]]::new($bytes), [Net.WebSockets.WebSocketMessageType]::Text, $true, [Threading.CancellationToken]::None).Wait()
    while ($true) {
      $o = (Recv) | ConvertFrom-Json
      if ($o.id -eq $my) {
        if ($o.error) { throw ("CDP {0}: {1}" -f $method, $o.error.message) }
        return $o.result
      }
    }
  }
  $H = @'
var vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0};
var T=e=>(e.innerText||"").replace(/\s+/g," ").trim();
var ctr=e=>{const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}};
'@
  function Js($expr) {
    $r = Cdp 'Runtime.evaluate' @{ expression = ($H + "`n" + $expr); returnByValue = $true; awaitPromise = $true }
    if ($r.exceptionDetails) { throw ("JS 오류: " + $r.exceptionDetails.text + " " + $r.exceptionDetails.exception.description) }
    return $r.result.value
  }
  function Mouse($x, $y) {
    [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $x; y = $y })
    Start-Sleep -Milliseconds 150
    [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $x; y = $y; button = 'left'; clickCount = 1 })
    [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $x; y = $y; button = 'left'; clickCount = 1 })
  }
  function Pt($finder) {
    $v = Js ("(()=>{const e=(" + $finder + ");return e?JSON.stringify(ctr(e)):null})()")
    if (-not $v) { return $null }
    return ($v | ConvertFrom-Json)
  }
  function Click($finder, $what) {
    $p = Pt $finder
    if (-not $p) { throw "화면에서 찾지 못했습니다: $what" }
    Mouse $p.x $p.y
    Log "click: $what"
  }
  function WaitFor($finder, $what, $sec) {
    for ($i = 0; $i -lt ($sec * 2); $i++) {
      if (Pt $finder) { return }
      Start-Sleep -Milliseconds 500
    }
    throw "기다렸지만 나타나지 않았습니다: $what"
  }
  function Sel($ph) { '[...document.querySelectorAll(".el-select")].find(e=>{const i=e.querySelector("input");return vis(e)&&i&&i.placeholder==="' + $ph + '"})' }
  function Item($txt) { '[...document.querySelectorAll(".el-select-dropdown__item")].find(e=>vis(e)&&T(e)==="' + $txt + '")' }
  function Btn($txt) { '[...document.querySelectorAll("button")].find(e=>vis(e)&&!e.disabled&&T(e)==="' + $txt + '")' }


  # --- Domeggook: read the waybill numbers after printing and save them next to the upload file (the site reads this file) ---
  $ScrapeJs = @'
(()=>{const T=e=>(e.innerText||"").replace(/\s+/g," ").trim();
const tables=[...document.querySelectorAll("table")].map(t=>({head:[...t.querySelectorAll("thead tr")].map(r=>[...r.children].map(T)),rows:[...t.querySelectorAll("tbody tr")].map(r=>[...r.children].map(T))}));
return JSON.stringify(tables.filter(t=>t.head.length||t.rows.length))})()
'@
  function Get-Trackings {
    $json = Js $ScrapeJs
    $tables = @($json | ConvertFrom-Json)
    $found = @{}
    foreach ($t in $tables) {
      foreach ($row in @($t.rows)) {
        $cells = @($row)
        $order = $cells | Where-Object { $_ -match '^\d{7,9}$' } | Select-Object -First 1
        $track = $cells | Where-Object { $_ -match '^[1-9]\d{3}-?\d{4}-?\d{4}$' -and $_ -ne $order } | Select-Object -First 1
        if ($track) { $track = ($track -replace '-', '') }
        if ($order -and $track) { $found[[string]$order] = [string]$track }
      }
    }
    # also look at the plain page text (label preview or list): "출고번호 : 77862828" near a 12-digit waybill
    $body = [string](Js '(document.body.innerText||"").replace(/\s+/g," ").slice(0,20000)')
    $tm = [regex]::Matches($body, '(?<![\d-])[1-9]\d{3}-\d{4}-\d{4}(?![\d-])')
    $om = [regex]::Matches($body, '출고번호\s*[:：]?\s*(\d{7,9})')
    if ($found.Count -eq 0 -and $tm.Count -gt 0 -and $om.Count -gt 0) { $found[[string]$om[0].Groups[1].Value] = ($tm[0].Value -replace '-', '') }
    $debug = @{ tables = @($tables | Select-Object -First 4 | ForEach-Object { @{ head = @($_.head | Select-Object -First 2); rows = @($_.rows | Select-Object -First 3) } }); pageText = $body.Substring([Math]::Min(250, $body.Length), [Math]::Min(2500, [Math]::Max(0, $body.Length - 250))) }
    return @{ map = $found; debug = $debug }
  }
  function Save-DomeResult($ok, $map, $note, $debug) {
    $list = @(); foreach ($k in $map.Keys) { $list += @{ orderNo = $k; trackingNo = $map[$k] } }
    $obj = @{ ok = $ok; createdAt = (Get-Date).ToString('o'); trackings = $list; note = $note; debug = $debug; uploadFile = $file.Name }
    $path = Join-Path $DomeDir ('한진송장결과_' + (Get-Date -Format 'yyyyMMddHHmmss') + '.json')
    [IO.File]::WriteAllText($path, ($obj | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    Log ("result saved: $path (trackings: {0})" -f $list.Count)
  }
  function Capture-Dome {
    $res = $null
    for ($i = 0; $i -lt 4; $i++) { Start-Sleep -Seconds 3; $res = Get-Trackings; if ($res.map.Count -gt 0) { break } }
    if ($res.map.Count -eq 0) {
      Log "송장번호가 현재 화면에 없어 재출력 화면에서 찾습니다."
      # close the instant-print dialog first, otherwise the router change is hidden behind it
      [void](Js '(()=>{const b=[...document.querySelectorAll(".el-dialog__headerbtn,.el-dialog__close")].find(e=>e.offsetParent!==null);if(b){b.click();return 1}return 0})()')
      Start-Sleep -Seconds 2
      $menuF2 = '[...document.querySelectorAll("a")].find(e=>vis(e)&&T(e)==="출고관리")'
      $subF2 = '[...document.querySelectorAll("a")].find(e=>vis(e)&&/재출력/.test(T(e))&&!/즉시/.test(T(e)))'
      $shown2 = $false
      for ($try = 0; $try -lt 4 -and -not $shown2; $try++) {
        $p2 = Pt $menuF2
        if ($p2) {
          if ($try -eq 0) { Mouse $p2.x $p2.y }
          else { [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = ($p2.x + 4); y = ($p2.y + 3) }); Start-Sleep -Milliseconds 200; [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $p2.x; y = $p2.y }) }
        }
        for ($i = 0; $i -lt 6; $i++) { Start-Sleep -Milliseconds 500; if (Pt $subF2) { $shown2 = $true; break } }
      }
      if ($shown2) { Click $subF2 '재출력 메뉴'; Start-Sleep -Seconds 5 }
      else { Log "재출력 메뉴를 찾지 못해 주소 이동을 시도합니다."; [void](Js '(()=>{const app=document.querySelector("#app")||document.body.firstElementChild;app.__vue__.$router.push("/release/reprint");return 1})()'); Start-Sleep -Seconds 5 }
      Log ("page: " + (Js 'location.pathname'))
      $sb = Pt (Btn '검색')
      if ($sb) { Mouse $sb.x $sb.y; Start-Sleep -Seconds 5 }
      $res = Get-Trackings
      if ($res.map.Count -eq 0) {
        $detail = Pt '[...document.querySelectorAll("td a,td button,td span,td div")].find(e=>vis(e)&&T(e)==="세부내역")'
        if ($detail) { Mouse $detail.x $detail.y; Start-Sleep -Seconds 5; $res = Get-Trackings } else { Log "재출력 목록에서 세부내역 버튼을 찾지 못했습니다." }
      }
    }
    Save-DomeResult ($res.map.Count -gt 0) $res.map ($(if ($res.map.Count -gt 0) { '' } else { '송장번호를 화면에서 찾지 못했습니다.' })) $res.debug
  }


  # --- Coupang: after printing, download the reprint detail xlsx (the site waits for it to build the shipment file) ---
  function Save-ReprintDetail($expected) {
    $since = (Get-Date).AddSeconds(-2)
    # close the instant-print dialog first, otherwise the menu is hidden behind it
    [void](Js '(()=>{[...document.querySelectorAll(".el-dialog__headerbtn")].filter(vis).forEach(b=>b.click());return 1})()')
    Start-Sleep -Seconds 2
    if ((Js 'location.pathname') -ne '/release/reprint') {
      $menuR = '[...document.querySelectorAll("a")].find(e=>vis(e)&&T(e)==="출고관리")'
      $subR = '[...document.querySelectorAll("a")].find(e=>vis(e)&&/재출력/.test(T(e))&&!/즉시/.test(T(e)))'
      $shownR = $false
      for ($try = 0; $try -lt 4 -and -not $shownR; $try++) {
        $p = Pt $menuR
        if ($p) {
          if ($try -eq 0) { Mouse $p.x $p.y }
          else { [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = ($p.x + 4); y = ($p.y + 3) }); Start-Sleep -Milliseconds 200; [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $p.x; y = $p.y }) }
        }
        for ($i = 0; $i -lt 6; $i++) { Start-Sleep -Milliseconds 500; if (Pt $subR) { $shownR = $true; break } }
      }
      if (-not $shownR) { throw "재출력 메뉴를 찾지 못했습니다." }
      Click $subR '재출력 메뉴'
      for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; if ((Js 'location.pathname') -eq '/release/reprint') { break } }
      if ((Js 'location.pathname') -ne '/release/reprint') { throw "재출력 화면으로 이동하지 못했습니다." }
    }
    # today's rows; prefer the same count as this upload, then the highest print round number
    $today = Get-Date -Format 'yyyy-MM-dd'
    $rowJs = '(()=>{const rows=[...document.querySelectorAll("tbody tr")].filter(e=>vis(e)&&T(e).includes("' + $today + '")&&e.querySelector("button.button-openpop"));if(!rows.length)return null;const same=rows.filter(e=>new RegExp("(^|\\D)' + $expected + '\\(").test(T(e)));const no=e=>Math.max(0,...(T(e).match(/\b[1-9]\d{9}\b/g)||[]).map(Number));return (same.length?same:rows).sort((a,b)=>no(b)-no(a))[0].querySelector("button.button-openpop")})()'
    # the search icon of this screen (the top "검색" button is the global menu search)
    $search = '(()=>{const i=[...document.querySelectorAll("i.icon-cgroup-search")].find(vis);return i?(i.closest("button")||i):null})()'
    $found = $false
    for ($try = 0; $try -lt 4 -and -not $found; $try++) {
      WaitFor $search '재출력 조회 아이콘' 15
      Click $search '재출력 조회'
      for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 500; if (Pt $rowJs) { $found = $true; break } }
    }
    if (-not $found) { throw "재출력 목록에서 오늘 출력 줄을 찾지 못했습니다." }
    Click $rowJs '세부내역 내역보기'
    WaitFor (Btn '세부내역 다운로드') '세부내역 다운로드 버튼' 20
    Start-Sleep -Seconds 1
    Click (Btn '세부내역 다운로드') '세부내역 다운로드'
    WaitFor (Btn '엑셀 다운로드') '엑셀 다운로드 버튼' 20
    Start-Sleep -Seconds 1
    [void](Cdp 'Browser.setDownloadBehavior' @{ behavior = 'allow'; downloadPath = $InvoiceDir })
    $saved = $null
    try {
      Click (Btn '엑셀 다운로드') '엑셀 다운로드'
      for ($i = 0; $i -lt 40 -and -not $saved; $i++) {
        Start-Sleep -Milliseconds 500
        $saved = Get-ChildItem -LiteralPath $InvoiceDir -Filter '재출력_세부내역_*.xlsx' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge $since -and $_.Length -gt 0 } | Select-Object -First 1
      }
    } finally {
      [void](Cdp 'Browser.setDownloadBehavior' @{ behavior = 'default' })
      [void](Js '(()=>{[...document.querySelectorAll(".el-dialog__headerbtn")].filter(vis).reverse().forEach(b=>b.click());return 1})()')
    }
    if (-not $saved) { throw "엑셀 다운로드를 눌렀지만 파일이 생기지 않았습니다." }
    Log ("detail saved: " + $saved.Name)
  }


  [void](Cdp 'Page.bringToFront' @{})
  [void](Cdp 'DOM.enable' @{})

  if ($DetailOnly) { Save-ReprintDetail 0; return }

  # 3) go to the new print screen
  $path = Js 'location.pathname'
  Log "page: $path"
  if ($path -ne '/release/listup-improvement') {
    $menuF = '[...document.querySelectorAll("a")].find(e=>vis(e)&&T(e)==="출고관리")'
    $hasMenu = $null
    Notify '한진에 로그인이 안 되어 있으면 한진 전용 크롬에서 로그인해 주세요. 로그인하면 자동으로 이어갑니다(최대 3분).'
    for ($i = 0; $i -lt 360 -and -not $hasMenu; $i++) { $hasMenu = Pt $menuF; if (-not $hasMenu) { Start-Sleep -Milliseconds 500 } }
    if (-not $hasMenu) { throw "한진 메뉴가 보이지 않습니다. 로그인되어 있는지 확인해 주세요." }
    $subF = '[...document.querySelectorAll("a")].find(e=>vis(e)&&T(e)==="출력자료등록(신규)")'
    $shown = $false
    for ($try = 0; $try -lt 4 -and -not $shown; $try++) {
      $p = Pt $menuF
      if ($p) {
        if ($try -eq 0) { Mouse $p.x $p.y }
        else { [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = ($p.x + 4); y = ($p.y + 3) }); Start-Sleep -Milliseconds 200; [void](Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $p.x; y = $p.y }) }
      }
      for ($i = 0; $i -lt 6; $i++) { Start-Sleep -Milliseconds 500; if (Pt $subF) { $shown = $true; break } }
    }
    if (-not $shown) { throw "출력자료등록(신규) 메뉴가 열리지 않았습니다." }
    Click '[...document.querySelectorAll("a")].find(e=>vis(e)&&T(e)==="출력자료등록(신규)")' '출력자료등록(신규)'
    for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; if ((Js 'location.pathname') -eq '/release/listup-improvement') { break } }
    if ((Js 'location.pathname') -ne '/release/listup-improvement') { throw "신규 출력 화면으로 이동하지 못했습니다." }
  }
  WaitFor (Btn '엑셀파일로 일괄등록') '엑셀파일로 일괄등록 버튼' 15
  Start-Sleep -Milliseconds 800

  # 4) form = Coupang [fixed] or Hanjin-basic (Domeggook)
  $form = Js ('(()=>{const e=' + (Sel '양식을 선택하세요.') + ';return e?e.querySelector("input").value:null})()')
  if ($form -ne $formName) {
    Click (Sel '양식을 선택하세요.') '양식 선택'
    Start-Sleep -Milliseconds 500
    Click (Item $formName) $formName
    Start-Sleep -Milliseconds 700
  }
  $form = Js ('(()=>{const e=' + (Sel '양식을 선택하세요.') + ';return e?e.querySelector("input").value:null})()')
  Log "form: $form"
  if ($form -ne $formName) { throw "양식이 '$formName'으로 선택되지 않았습니다(현재: $form)." }

  # 5) skip-rows = 1
  $skipFinder = '(()=>{const D=[...document.querySelectorAll("dt")].find(e=>T(e).replace(/\s/g,"")==="행생략");if(!D)return null;return D.parentElement.querySelector(".el-select")})()'
  $skip = Js ('(()=>{const e=' + $skipFinder + ';return e?e.querySelector("input").value:null})()')
  Log "skip rows: $skip"
  if ($skip -ne '1') {
    Click $skipFinder '행생략'
    Start-Sleep -Milliseconds 500
    Click (Item '1') '행생략 1'
    Start-Sleep -Milliseconds 500
  }

  # 6) upload the xlsx (hidden file input, no file dialog)
  $doc = Cdp 'DOM.getDocument' @{ depth = 0 }
  $q = Cdp 'DOM.querySelector' @{ nodeId = $doc.root.nodeId; selector = 'input[type=file]' }
  if (-not $q.nodeId) { throw "파일 올리기 칸을 찾지 못했습니다." }
  [void](Cdp 'DOM.setFileInputFiles' @{ files = @($tmp); nodeId = $q.nodeId })
  Log "uploaded: $($file.Name)"
  $total = 0
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    $t = Js '(()=>{const D=[...document.querySelectorAll("dt")].find(e=>T(e)==="Total");const v=D&&D.nextElementSibling?parseInt(T(D.nextElementSibling)):0;return v>0?v:0})()'
    if ($t -gt 0) { $total = $t; break }
  }
  if ($total -le 0) { throw "엑셀을 올렸지만 송장 목록이 나타나지 않았습니다. 한진 화면의 안내 창을 확인해 주세요." }
  Log "rows loaded: $total"
  Start-Sleep -Seconds 1

  # 7) select all rows, freight type S, apply
  $cb = '[...document.querySelectorAll("th .el-checkbox")].find(vis)'
  $pre = Js ('(()=>{const e=' + $cb + ';return e?e.classList.contains("is-checked"):false})()')
  if (-not $pre) { Click $cb '전체 선택'; Start-Sleep -Milliseconds 700 }
  $checked = Js ('(()=>{const e=' + $cb + ';return e?e.classList.contains("is-checked"):false})()')
  if (-not $checked) { throw "목록 전체 선택이 되지 않았습니다." }
  if ($true) {
    Click (Sel '운임타입') '운임타입'
    Start-Sleep -Milliseconds 500
    $items = Js '[...document.querySelectorAll(".el-select-dropdown__item")].filter(vis).map(T).join(" / ")'
    Log "freight options: $items"
    $s = Pt (Item 'S')
    if (-not $s) { throw "운임타입 목록에 'S'가 없습니다(목록: $items)." }
    Mouse $s.x $s.y
    Start-Sleep -Milliseconds 600
    Click (Btn '적용') '적용'
    Start-Sleep -Seconds 2
    $ok = Pt (Btn '확인')
    if ($ok) { Click (Btn '확인') '안내 확인' ; Start-Sleep -Seconds 1 }
  }

  # 8) web instant print
  Click (Btn '웹 즉시출력') '웹 즉시출력'
  $popPrint = '[...document.querySelectorAll(".el-dialog button, .el-dialog__wrapper button")].find(e=>vis(e)&&!e.disabled&&T(e)==="출력")'
  WaitFor $popPrint '즉시 출력 창의 출력 버튼' 40
  Start-Sleep -Seconds 4
  $g = Pt (Btn '확인')
  if ($g) { Click (Btn '확인') '안내 확인'; Start-Sleep -Seconds 2 }
  if ($DryRun) { Log "DryRun: 즉시 출력 창에서 '출력' 누르기 직전에서 멈춥니다. 화면을 확인하세요."; return }
  if ($mode -eq 'coupang') { Set-Turned; Start-Sleep -Seconds 2 }
  Click $popPrint '출력'
  $direct = '[...document.querySelectorAll("button")].find(e=>vis(e)&&!e.disabled&&T(e).includes("프린터 바로 출력"))'
  $found = $false
  for ($i = 0; $i -lt 20; $i++) { if (Pt $direct) { $found = $true; break }; Start-Sleep -Seconds 1 }
  if ($found) { Click $direct '프린터 바로 출력' } else { Log "프린터 바로 출력 버튼은 나타나지 않음(출력만 눌렀음)" }
  if ($mode -eq 'dome') { try { Capture-Dome } catch { Log ("tracking capture error: " + $_.Exception.Message); try { Save-DomeResult $false @{} $_.Exception.Message $null } catch {} } }
  Log "DONE: 출력을 눌렀습니다."
  if ($mode -eq 'dome') { Notify '송장 출력을 눌렀습니다. 프린터에서 송장이 나오는지 확인해 주세요.' }
  else {
    Notify '송장 출력을 눌렀습니다. 프린터에서 송장이 나오는지 확인해 주세요. 잠시 뒤 세부내역을 자동으로 받으니 한진 전용 크롬은 닫지 마세요.'
    # give the printout time to reach the printer before leaving the print screen
    Start-Sleep -Seconds 25
    Set-Normal
    try { Save-ReprintDetail $total }
    catch {
      Log ("detail download failed: " + $_.Exception.Message)
      Notify ("송장 출력은 끝났지만 세부내역 받기가 안 됐습니다. 다시 출력하지 마세요. " + $_.Exception.Message)
    }
  }
}
catch {
  Log ("STOP: " + $_.Exception.Message)
  if ($mode -eq 'dome') { try { Save-DomeResult $false @{} ("STOP: " + $_.Exception.Message) $null } catch {} }
  Notify ("자동 출력이 멈췄습니다: " + $_.Exception.Message)
  Write-Host ""
  Write-Host ("멈춤: " + $_.Exception.Message) -ForegroundColor Yellow
}
finally {
  if ($script:rotated) { Set-Normal }
}
