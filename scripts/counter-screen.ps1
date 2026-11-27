<#
  Opens the store console for a counter's screen in its own Microsoft Edge (or Chrome)
  window that prints straight to this computer's default printer, with no print dialog.
  That is what lets "Print on accept" print the kitchen ticket and customer copy the
  moment staff press Accept.

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\counter-screen.ps1
    powershell -ExecutionPolicy Bypass -File scripts\counter-screen.ps1 -Url https://your-cinezo-host/owner?view=orders

  Notes:
  - Slips go to the Windows default printer. Check it with: Get-CimInstance Win32_Printer | Where-Object Default
  - The window uses its own browser profile (in %LOCALAPPDATA%\Cinezo\counter-screen), because
    silent printing only applies to a fresh browser process. Sign in there once; it remembers you.
  - Choose the paper on the Live orders page: 80 mm bill printer (default), 58 mm, or A4 for testing.
  - On the thermal printer's Windows driver, pick its roll paper size, cut after each page,
    and trim trailing blank paper, so the kitchen ticket and customer copy come out as two cut slips.
#>
param(
  [string]$Url = "http://127.0.0.1:5173/owner?view=orders"
)

$candidates = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $browser) {
  Write-Error "Microsoft Edge or Google Chrome is needed for silent printing."
  exit 1
}

$printer = (Get-CimInstance Win32_Printer | Where-Object Default).Name
if ($printer) { Write-Host "Slips will print on: $printer" } else { Write-Warning "No default printer is set." }

$profileDir = Join-Path $env:LOCALAPPDATA "Cinezo\counter-screen"
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
Start-Process -FilePath $browser -ArgumentList @(
  "--kiosk-printing",
  "--user-data-dir=`"$profileDir`"",
  "--no-first-run",
  "--app=$Url"
)
