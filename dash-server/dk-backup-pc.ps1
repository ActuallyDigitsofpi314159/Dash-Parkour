# dk-backup-pc.ps1: Digits' Windows PC keeps its own copy of the Pi's accounts, scores and
# party data, taken every night (04:30, or as soon as the PC is on after that), so losing
# the Pi (and the old Pi's copies) can't wipe every account. It keeps the last 30 nights
# in DK-Backups in the user folder. The key it uses can only take a copy (dk-backup allow pc).
#   powershell -ExecutionPolicy Bypass -File dk-backup-pc.ps1 setup   once (then the line
#                                     it shows goes to Kineto, or runs on the Pi)
#   ... dk-backup-pc.ps1 now          take a copy now
#   ... dk-backup-pc.ps1              the copies it has, and how the last nights went
#   ... dk-backup-pc.ps1 off          stop the nightly copies (the copies stay)
param([string]$What = "status")

$PiHost = "192.168.4.44"       # the 4B on the home network (reserve it in the router)
$PiUser = "dk"
$Here = Join-Path $HOME "DK-Backups"   # (not Documents: OneDrive would upload every account to the cloud)
$Store = Join-Path $Here "copies"
$Key = Join-Path $HOME ".ssh\dk_backup_ed25519"
$Keep = 30
$Task = "DK Backup (nightly copy of the Pi)"
$LogF = Join-Path $Here "backup.log"
$Script = Join-Path $Here "dk-backup-pc.ps1"

function Log($t) { Add-Content -Path $LogF -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $t) }

function Take {
    New-Item -ItemType Directory -Force -Path $Store | Out-Null
    $night = Get-Date -Format "yyyy-MM-dd"
    $tmp = Join-Path $Store ".dk-$night.tmp"
    $out = Join-Path $Store "dk-$night.tar.gz"
    # (cmd's > keeps the bytes as they are; PowerShell's would turn them into text)
    $cmd = "ssh -i `"$Key`" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30 $PiUser@$PiHost pull > `"$tmp`" 2>> `"$LogF`""
    cmd /c $cmd
    $ok = ($LASTEXITCODE -eq 0) -and (Test-Path $tmp) -and ((Get-Item $tmp).Length -gt 1000)
    if ($ok) { tar -tzf $tmp *> $null; $ok = ($LASTEXITCODE -eq 0) }
    if ($ok) {
        Move-Item -Force $tmp $out
        $size = (Get-Item $out).Length
        Log "ok $out ($size bytes)"
        Get-ChildItem $Store -Filter "dk-*.tar.gz" | Sort-Object Name -Descending | Select-Object -Skip $Keep | Remove-Item -Force
        Write-Host "Copy taken: $out ($size bytes)"
    } else {
        Remove-Item -Force -ErrorAction SilentlyContinue $tmp
        Log "FAILED (see above)"
        Write-Host "The copy failed: see $LogF"
        exit 1
    }
}

function Setup {
    New-Item -ItemType Directory -Force -Path $Here, (Join-Path $HOME ".ssh") | Out-Null
    if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) {
        Write-Host "This PC has no ssh. Settings > System > Optional features > Add a feature > OpenSSH Client, then run this again."
        exit 1
    }
    if (-not (Test-Path $Key)) { cmd /c "ssh-keygen -q -t ed25519 -N `"`" -C `"dk-backup copy for pc`" -f `"$Key`"" }
    if ($PSCommandPath -ne $Script) { Copy-Item -Force $PSCommandPath $Script }
    # (the Pi's own key, remembered now so the nightly copy doesn't stop to ask)
    cmd /c "ssh-keyscan -t ed25519 $PiHost >> `"$HOME\.ssh\known_hosts`" 2>nul"
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`" run"
    $trigger = New-ScheduledTaskTrigger -Daily -At "4:30AM"
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
    Register-ScheduledTask -TaskName $Task -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    $pub = (Get-Content "$Key.pub").Split(" ")[0..1] -join " "
    Write-Host ""
    Write-Host "Nightly copies at 4:30 AM into $Store."
    Write-Host "Last step: send Kineto this line (or run it on the Pi):"
    Write-Host ""
    Write-Host "  dk-backup allow pc `"$pub`""
    Write-Host ""
}

function Status {
    Write-Host "Copies in $Store (the last $Keep nights):"
    Get-ChildItem $Store -Filter "dk-*.tar.gz" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | ForEach-Object { Write-Host ("  {0}  {1:N0} KB" -f $_.Name, ($_.Length / 1KB)) }
    Write-Host "Last nights:"
    if (Test-Path $LogF) { Select-String -Path $LogF -Pattern " (ok|FAILED)" | Select-Object -Last 5 | ForEach-Object { Write-Host ("  " + $_.Line) } }
}

switch ($What) {
    "run" { Take }
    "now" { Take }
    "setup" { Setup }
    "off" { Unregister-ScheduledTask -TaskName $Task -Confirm:$false -ErrorAction SilentlyContinue; Write-Host "No more nightly copies (the ones in $Store stay)." }
    default { Status }
}
