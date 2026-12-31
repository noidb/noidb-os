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
# 2026-12-31: '자동실행 중단' button on the site. It puts NOIDB_STOP on the clipboard and starts this helper;
# that second run only leaves a flag, and the running one stops at its next step.
$stopFlag = Join-Path $PSScriptRoot 'stop.flag'
$runStarted = Get-Date
$stopClip = ''
try { $stopClip = [string](Get-Clipboard -Raw) } catch {}
if ($stopClip -match '^NOIDB_STOP:(\d+)') {
  if ([Math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$Matches[1]) -lt 180000) {
    Set-Content -LiteralPath $stopFlag -Value 'stop'
    try { Set-Clipboard -Value ' ' } catch {}
    Log '=== stop requested ==='
    exit
  }
}
function Check-Stop {
  $f = Get-Item -LiteralPath $stopFlag -ErrorAction SilentlyContinue
  if ($f -and $f.LastWriteTime -gt $runStarted) { throw '중단 버튼을 눌러 멈췄습니다.' }
}
$created = $false
$mutex = New-Object Threading.Mutex($true, 'NoidbHanjinAutoPrint', [ref]$created)
if (-not $created) { Log 'already running: skip'; exit }
$InvoiceDir = 'G:\내 드라이브\쿠팡데이터\한진택배 송장파일'
$MaxAgeHours = 3

  # --- Coupang: wait for the output set in Google Drive, then print documents (Samsung A4) and barcodes (BarTender) ---
  $OutputRoot = 'G:\내 드라이브\쿠팡데이터\쉽먼트업로드완성\쉽먼트출력세트'
  function Find-Printer($pattern) {
    Add-Type -AssemblyName System.Drawing
    @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters) | Where-Object { $_ -like $pattern } | Select-Object -First 1
  }
  # Renders each PDF page with Windows' own PDF engine and sends it to the named printer (no PDF program or dialog needed).
  function Print-Pdf($path, $printer) {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
    $methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
    $asOp = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
    $asAction = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
    function Await($op, $type) { $t = $asOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result }
    $local = Join-Path $env:TEMP 'noidb_output_set.pdf'
    Copy-Item -LiteralPath $path -Destination $local -Force
    $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($local)) ([Windows.Storage.StorageFile])
    $pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($sf)) ([Windows.Data.Pdf.PdfDocument])
    $script:pages = New-Object System.Collections.ArrayList
    for ($n = 0; $n -lt $pdf.PageCount; $n++) {
      $page = $pdf.GetPage($n)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $opt = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      $opt.DestinationWidth = [uint32]($page.Size.Width * 300 / 96)
      $task = $asAction.Invoke($null, @($page.RenderToStreamAsync($stream, $opt)))
      $task.Wait()
      [void]$script:pages.Add([System.Drawing.Image]::FromStream([System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)))
      $page.Dispose()
    }
    if ($script:pages.Count -eq 0) { throw "PDF에 인쇄할 쪽이 없습니다." }
    $doc = New-Object System.Drawing.Printing.PrintDocument
    $doc.DocumentName = 'NOID-B 부착문서 동봉내역서'
    $doc.PrinterSettings.PrinterName = $printer
    $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Simplex
    $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
    $script:pageNo = 0
    $doc.add_QueryPageSettings({ param($sender, $e) $img = $script:pages[$script:pageNo]; $e.PageSettings.Landscape = ($img.Width -gt $img.Height) })
    $doc.add_PrintPage({
      param($sender, $e)
      $img = $script:pages[$script:pageNo]
      $area = $e.PageSettings.PrintableArea
      $pw = if ($e.PageSettings.Landscape) { $area.Height } else { $area.Width }
      $ph = if ($e.PageSettings.Landscape) { $area.Width } else { $area.Height }
      $scale = [Math]::Min($pw / $img.Width, $ph / $img.Height)
      $w = $img.Width * $scale; $h = $img.Height * $scale
      $e.Graphics.DrawImage($img, [single](($pw - $w) / 2), [single](($ph - $h) / 2), [single]$w, [single]$h)
      $script:pageNo++
      $e.HasMorePages = $script:pageNo -lt $script:pages.Count
    })
    $doc.Print()
    Log ("printed documents: {0} pages -> {1}" -f $script:pages.Count, $printer)
    foreach ($img in $script:pages) { $img.Dispose() }
  }
  function Print-Barcodes($printer) {
    $btw = Join-Path $OutputRoot '바코드양식_로켓_쉽먼트구분.btw'
    if (-not (Test-Path -LiteralPath $btw)) { throw "바코드 양식 파일이 없습니다: $btw" }
    $exe = $null
    foreach ($key in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\bartend.exe', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\bartend.exe') {
      if (-not $exe -and (Test-Path $key)) { $exe = (Get-Item $key).GetValue('') }
    }
    if (-not $exe) { $exe = Get-ChildItem "$env:ProgramFiles\Seagull\*\bartend.exe", "${env:ProgramFiles(x86)}\Seagull\*\bartend.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName }
    if (-not $exe) { throw "바텐더(bartend.exe)를 찾지 못했습니다." }
    $exe = $exe.Trim('"')
    Start-Process -FilePath $exe -ArgumentList ('/F="{0}" /PRN="{1}" /P /X' -f $btw, $printer)
    Log ("barcode print started -> {0}" -f $printer)
  }
  # $date (yyyyMMdd) = print-only run from the site button: that date's set, printed again even if printed before
  function Print-OutputSet($since, $date) {
    # a new run may start while this one waits
    try { $mutex.ReleaseMutex() } catch {}
    $doneFile = Join-Path $PSScriptRoot 'printed_output_sets.txt'
    $current = Join-Path $OutputRoot '현재\바코드출력.xlsx'
    $minutes = if ($date) { 2 } else { 30 }
    Log ("출력세트를 기다립니다(최대 {0}분)." -f $minutes)
    $deadline = (Get-Date).AddMinutes($minutes)
    $pdf = $null
    while ((Get-Date) -lt $deadline -and -not $pdf) {
      if (-not $date) { Start-Sleep -Seconds 10 }
      Check-Stop
      $pdf = Get-ChildItem -LiteralPath $OutputRoot -Recurse -Filter '01_*.pdf' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -ge $since -and $_.Length -gt 0 -and (-not $date -or $_.Directory.Name -like "$date*") -and ($date -or -not (Test-Path $doneFile) -or -not (Select-String -LiteralPath $doneFile -SimpleMatch ("{0}|{1:o}" -f $_.FullName, $_.LastWriteTime) -Quiet)) } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($date -and -not $pdf) { Start-Sleep -Seconds 5 }
    }
    if (-not $pdf) { throw "출력세트가 만들어지지 않아 인쇄하지 않았습니다." }
    if ($date) { $since = $pdf.LastWriteTime.AddMinutes(-2) }
    $key = "{0}|{1:o}" -f $pdf.FullName, $pdf.LastWriteTime
    if (-not $date -and (Test-Path $doneFile) -and (Select-String -LiteralPath $doneFile -SimpleMatch $key -Quiet)) { Log "이미 인쇄한 출력세트라 건너뜁니다."; return }
    Add-Content -LiteralPath $doneFile -Value $key -Encoding UTF8
    Start-Sleep -Seconds 5
    $errors = @()
    try {
      $a4 = Find-Printer '*M203*'
      if (-not $a4) { throw "삼성 M203x 프린터를 찾지 못했습니다." }
      Check-Stop
      Print-Pdf $pdf.FullName $a4
    } catch { $errors += ('내역서·라벨: ' + $_.Exception.Message) }
    try {
      $label = Find-Printer '*TTP-244*'
      if (-not $label) { throw "바코드 프린터(TSC TTP-244)를 찾지 못했습니다." }
      $fresh = $false
      for ($i = 0; $i -lt 36 -and -not $fresh; $i++) {
        $x = Get-Item -LiteralPath $current -ErrorAction SilentlyContinue
        if ($x -and $x.LastWriteTime -ge $since) { $fresh = $true } else { Start-Sleep -Seconds 5 }
      }
      if (-not $fresh) { throw "바텐더용 바코드출력.xlsx가 새로 갱신되지 않아 바코드는 인쇄하지 않았습니다." }
      Start-Sleep -Seconds 5
      Check-Stop
      Print-Barcodes $label
    } catch { $errors += ('바코드: ' + $_.Exception.Message) }
    if ($errors.Count) { throw ($errors -join ' / ') }
    Notify '내역서·라벨·바코드 인쇄를 보냈습니다.'
  }

try {
  $startedAt = Get-Date
  # print-only request: the site button puts a short-lived token on the clipboard, then starts this helper
  $clip = ''
  try { $clip = [string](Get-Clipboard -Raw) } catch {}
  if ($clip -match '^NOIDB_PRINT_ONLY:(20\d{6}):(\d+)') {
    $date = $Matches[1]
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$Matches[2]
    if ([Math]::Abs($age) -lt 180000) {
      try { Set-Clipboard -Value ' ' } catch {}
      Log ("=== print only: {0} ===" -f $date)
      Print-OutputSet $startedAt.Date $date
      return
    }
  }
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
  # safety: never print the same invoices twice (a reprint detail newer than the upload file means it was printed)
  if ($mode -eq 'coupang' -and -not $DetailOnly) {
    $printed = Get-ChildItem -LiteralPath $InvoiceDir -Filter '재출력_세부내역_*.xlsx' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt $file.LastWriteTime } | Select-Object -First 1
    if ($printed) {
      # no second set of invoices, but the rest of the chain goes on, so still wait for the output set and print it
      Log "이 송장 파일은 이미 출력해서 송장은 다시 뽑지 않습니다."
      Notify "송장은 이미 뽑아서 다시 뽑지 않습니다. 내역서·라벨·바코드는 이어서 인쇄합니다."
      Print-OutputSet $startedAt
      return
    }
  }
  $formName = if ($mode -eq 'dome') { '한진-기본' } else { '쿠팡 [고정형]' }
  $tmp = Join-Path $env:TEMP 'noidb_hanjin_upload.xlsx'
  Copy-Item -LiteralPath $file.FullName -Destination $tmp -Force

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
    Check-Stop
    $p = Pt $finder
    if (-not $p) { throw "화면에서 찾지 못했습니다: $what" }
    Mouse $p.x $p.y
    Log "click: $what"
  }
  function WaitFor($finder, $what, $sec) {
    for ($i = 0; $i -lt ($sec * 2); $i++) {
      Check-Stop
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

  # 8) waybill instant print (OZ viewer prints directly, same as by hand). Do NOT use '웹 즉시출력':
  #    that goes through Chrome's own printing and the label comes out upside down.
  Click (Btn '운송장 즉시출력') '운송장 즉시출력'
  $direct = '[...document.querySelectorAll("button")].find(e=>vis(e)&&!e.disabled&&T(e).includes("프린터 바로 출력"))'
  WaitFor $direct '프린터 바로 출력 버튼' 40
  # the button shows before the OZ viewer inside the dialog is ready
  Start-Sleep -Seconds 12
  $g = Pt (Btn '확인')
  if ($g) { Click (Btn '확인') '안내 확인'; Start-Sleep -Seconds 2 }
  if ($DryRun) { Log "DryRun: '프린터 바로 출력' 누르기 직전에서 멈춥니다. 화면을 확인하세요."; return }
  Click $direct '프린터 바로 출력'
  Start-Sleep -Seconds 3
  $g = Pt (Btn '확인')
  if ($g) { Click (Btn '확인') '안내 확인' }
  if ($mode -eq 'dome') { try { Capture-Dome } catch { Log ("tracking capture error: " + $_.Exception.Message); try { Save-DomeResult $false @{} $_.Exception.Message $null } catch {} } }
  Log "DONE: 출력을 눌렀습니다."
  if ($mode -eq 'dome') { Notify '송장 출력을 눌렀습니다. 프린터에서 송장이 나오는지 확인해 주세요.' }
  else {
    Notify '송장 출력을 눌렀습니다. 프린터에서 송장이 나오는지 확인해 주세요. 잠시 뒤 세부내역을 자동으로 받으니 한진 전용 크롬은 닫지 마세요.'
    # give the printout time to reach the printer before leaving the print screen
    Start-Sleep -Seconds 40
    try { Save-ReprintDetail $total }
    catch {
      Log ("detail download failed: " + $_.Exception.Message)
      Notify ("송장 출력은 끝났지만 세부내역 받기가 안 됐습니다. 다시 출력하지 마세요. " + $_.Exception.Message)
    }
    try { Print-OutputSet $startedAt }
    catch {
      Log ("output set print failed: " + $_.Exception.Message)
      Notify ("자동 인쇄가 안 된 것이 있습니다. " + $_.Exception.Message)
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
