# NOID-B: 출력세트 통합 PDF를 기본 프린터로 자동 출력한다.
param([string]$ProtocolUrl)

$ErrorActionPreference = 'Stop'
$root = 'G:\내 드라이브\쿠팡데이터\쉽먼트업로드완성\쉽먼트출력세트'
$match = [regex]::Match($ProtocolUrl, '^noidbprint:(20\d{6})$', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
if (-not $match.Success) { throw '출력 날짜를 확인하지 못했습니다.' }
$folder = Join-Path $root $match.Groups[1].Value
$deadline = (Get-Date).AddMinutes(3)
$pdf = $null
while ((Get-Date) -lt $deadline -and -not $pdf) {
  if (Test-Path -LiteralPath $folder) {
    $pdf = Get-ChildItem -LiteralPath $folder -Filter '01_부착문서_동봉내역서_통합*.pdf' -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
  }
  if (-not $pdf) { Start-Sleep -Seconds 3 }
}
if (-not $pdf) { throw "통합 출력 PDF가 아직 동기화되지 않았습니다: $folder" }
Start-Process -LiteralPath $pdf.FullName -Verb Print

