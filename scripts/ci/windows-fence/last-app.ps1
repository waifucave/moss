# What the sandbox's setup leaves in Windows when both apps are removed, by the release's own installers on a disposable runner: both installed, the
# sandbox set up as the app's button does it, one command of a bot run in it, one app removed (the sandbox still answers and runs a command), then the
# other. The machine as it was before the installers is compared with the machine after the last uninstall, and every difference is printed: an
# account, a group, a right, a task, a folder, a registry key, a profile, a filter, the COM restriction, or an access list that changed, is a failure.
# The person's home (~\.moss) must hold every file it held. Run by installer-smoke.yml; never on a person's computer.
param([Parameter(Mandatory)][string]$Dist)
. "$PSScriptRoot/lib.ps1"
if ($env:RUNNER_ENVIRONMENT -ne "github-hosted") { throw "a GitHub-hosted runner only: this installs, sets up and removes programs" }
$ProgramDataDir = [Environment]::GetFolderPath("CommonApplicationData")
$ProgramFilesDir = [Environment]::GetFolderPath("ProgramFiles")
$Home1 = Join-Path $env:USERPROFILE ".moss"
$Version = (Get-Content -Raw (Join-Path $Root "apps/desktop/package.json") | ConvertFrom-Json).version
$Apps = [ordered]@{
  moss = @{ product = "MOSS"; dir = Join-Path $env:LOCALAPPDATA "Programs\@waifucavemoss-moss"; setup = "MOSS-Setup-$Version.exe" }
  code = @{ product = "MOSS Code"; dir = Join-Path $env:LOCALAPPDATA "Programs\@waifucavemoss-desktop"; setup = "MOSS-Code-Setup-$Version.exe" }
}
# The system folders the launcher shuts to its accounts (srt-win's ambient.rs), and the Startup folders setup denies them.
$Watched = @($ProgramDataDir, $env:PUBLIC) + @("Temp", "Tasks", "tracing", "Registration\CRMLog", "System32\FxsTmp", "System32\com\dmp", "System32\spool\PRINTERS", "System32\spool\drivers\color",
  "SysWOW64\FxsTmp", "SysWOW64\com\dmp", "SysWOW64\Tasks" | ForEach-Object { Join-Path $env:SystemRoot $_ }) +
  @([Environment]::GetFolderPath("Startup"), [Environment]::GetFolderPath("CommonStartup")) | Where-Object { Test-Path -LiteralPath $_ }

# A list's entries, each without its "inherited" mark.
function Get-Entries([string]$Sddl) { foreach ($e in [regex]::Matches($Sddl, '[(][^)]*[)]')) { $e.Value -replace '^([(][A-Z]*;[A-Z]*?)ID;', '$1;' } }
function Get-Twice { foreach ($w in $Watched) { $n = @(Get-Entries (Get-Acl -LiteralPath $w).Sddl | Group-Object | Where-Object Count -gt 1).Count; if ($n -gt 0) { "$n entries stand twice, with the same rights: $w" } } }
function Get-Machine {
  $m = [ordered]@{}
  $m["account"] = @(Get-LocalUser | ForEach-Object Name)
  $m["group"] = @(Get-LocalGroup | ForEach-Object Name)
  $cfg = Join-Path $env:RUNNER_TEMP "rights-$([guid]::NewGuid()).inf"
  & secedit.exe /export /areas USER_RIGHTS /cfg $cfg /quiet | Out-Null
  $m["right"] = @(Get-Content -LiteralPath $cfg | Where-Object { $_ -like "SeDeny*" })
  $m["task"] = @(Get-ScheduledTask | Where-Object { "$($_.TaskPath)$($_.TaskName)" -match "moss|sandbox" } | ForEach-Object { "$($_.TaskPath)$($_.TaskName)" })
  $m["folder"] = @(Get-ChildItem -LiteralPath $ProgramFilesDir, "C:\Users" -Force -Directory -ErrorAction SilentlyContinue | ForEach-Object FullName) +
    @(Get-ChildItem -LiteralPath $ProgramDataDir, $env:LOCALAPPDATA -Force -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "moss|sandbox" } | ForEach-Object FullName)
  $m["registry key"] = @(Get-ChildItem "HKLM:\SOFTWARE" | Where-Object { $_.PSChildName -match "moss|sandbox" } | ForEach-Object Name)
  $m["profile"] = @(Get-ChildItem "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList" | ForEach-Object PSChildName)
  $hidden = Get-Item "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList" -ErrorAction SilentlyContinue
  $m["hidden account"] = @(if ($null -ne $hidden) { $hidden.GetValueNames() })
  $com = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -ErrorAction SilentlyContinue).MachineLaunchRestriction
  $m["COM launch restriction"] = @(if ($null -eq $com) { "none" } else { [Convert]::ToBase64String($com) })
  # What each list grants and refuses: without the "worked out by inheritance" flags, and an entry that stands twice counted once. (On a list without that
  # flag, Windows writes the inherited entries out as the folder's own at setup's first deny, beside the inherited ones: the same rights. Get-Twice says where.)
  $m["access list"] = @(foreach ($w in $Watched) {
    $sddl = (Get-Acl -LiteralPath $w).Sddl
    $head = [regex]::Replace($sddl.Substring(0, $sddl.IndexOf([char]40)), '(?:AR)?(?:AI)?$', '')
    "$w $head" + (@(Get-Entries $sddl | Select-Object -Unique) -join "")
  })
  return $m
}
function Compare-Machine($Before, $After) {
  foreach ($k in $Before.Keys) {
    foreach ($d in Compare-Object @($Before[$k] | Sort-Object -Unique) @($After[$k] | Sort-Object -Unique)) {
      if ($d.SideIndicator -eq "=>") { "${k}, not there before: $($d.InputObject)" } else { "${k}, gone or changed: $($d.InputObject)" }
    }
  }
}
function Invoke-Uninstaller([string]$Key) {
  $app = $Apps[$Key]
  # As its own stub runs it: copied out of the install folder and waited for.
  $copy = Join-Path $env:RUNNER_TEMP "un-$Key-$([guid]::NewGuid()).exe"
  Copy-Item -LiteralPath (Join-Path $app.dir "Uninstall $($app.product).exe") $copy
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $copy -ArgumentList "/S _?=$($app.dir)" -PassThru
  if (-not $p.WaitForExit(1200 * 1000)) { & taskkill.exe /T /F /PID $p.Id | Out-Null; throw "$($app.product)'s uninstaller didn't end in 20 minutes" }
  Write-Host "== $($app.product) removed: exit $($p.ExitCode) in $([int]$sw.Elapsed.TotalSeconds) s; its folder $(if (Test-Path -LiteralPath $app.dir) { 'IS STILL THERE' } else { 'is gone' })"
  if ($p.ExitCode -ne 0 -or (Test-Path -LiteralPath $app.dir)) { throw "$($app.product)'s uninstall failed" }
  $log = Join-Path $Home1 "logs\installer-hooks.log"
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 40 | ForEach-Object { Write-Host "   hooks' log: $_" } }
}
function Invoke-BotCommand([string]$Word) {
  $code = Invoke-Limited "a bot's command in the sandbox ($Word)" (Get-Command bun).Source @((Join-Path $Root "scripts/ci/windows-fence/one-command.ts"), $Home1, $Word) 600
  if ($code -ne 0) { throw "the bot's command ($Word) didn't run in the sandbox" }
}
function Get-HomeFiles { @(Get-ChildItem -LiteralPath $Home1 -Recurse -File -Force | Where-Object { $_.FullName -notmatch "\\\.moss\\(run|logs)\\|\.db-(wal|shm)$|\.lock$|\.tmp$" } | ForEach-Object FullName) }

Write-Output "C:\ProgramData as Windows has it: $((Get-Acl -LiteralPath $ProgramDataDir).Sddl)"
$before = Get-Machine
Get-Twice | ForEach-Object { Write-Output "before: $_" }
Write-Output "before: $(($before.Keys | ForEach-Object { "$_ $(@($before[$_]).Count)" }) -join ', ')"

foreach ($k in $Apps.Keys) {
  $p = Start-Process -FilePath (Join-Path $Dist $Apps[$k].setup) -ArgumentList "/S" -PassThru -Wait
  for ($i = 0; $i -lt 60 -and -not (Test-Path -LiteralPath (Join-Path $Apps[$k].dir "$($Apps[$k].product).exe")); $i++) { Start-Sleep 1 }
  Write-Output "$($Apps[$k].product) installed: exit $($p.ExitCode)"
}
# The app started once and quit: the engine is then the home's own copy, running, with its login start, as on a person's computer.
$exe = Join-Path $Apps.moss.dir "MOSS.exe"
$app = Start-Process -FilePath $exe -ArgumentList "--moss-headless" -PassThru
$homeEngine = Join-Path $Home1 "bin\daemon\moss-core.exe"
for ($i = 0; $i -lt 180; $i++) { Start-Sleep 1; if ((Test-Path -LiteralPath $homeEngine) -and (& $homeEngine autostart status --json 2>$null | Out-String) -match '"running":\s*true') { break } }
Start-Process -FilePath $exe -ArgumentList "--moss-headless --quit" -Wait
if (-not $app.WaitForExit(30000)) { & taskkill.exe /T /F /PID $app.Id | Out-Null }
if (-not (Test-Path -LiteralPath $homeEngine)) { throw "the app put no engine in the home" }
Write-Output "the home's engine is in place after $i s"
New-Item -ItemType Directory -Force -Path (Join-Path $Home1 "bots\smoke\memory") | Out-Null
Set-Content -LiteralPath (Join-Path $Home1 "bots\smoke\memory\note.md") -Value "a bot remembers this"

# The setup as the app's button starts it (win-first-run.ts): elevated, from the installed engine.
$notes = Join-Path $env:LOCALAPPDATA "sandbox-runtime"
Write-Output "the launcher's notes before the setup: $(if (Test-Path -LiteralPath $notes) { "there since $((Get-Item -LiteralPath $notes -Force).CreationTimeUtc.ToString('HH:mm:ss.fff'))" } else { 'none' }); now $((Get-Date).ToUniversalTime().ToString('HH:mm:ss.fff'))"
$setupLog = Join-Path $env:RUNNER_TEMP "first-run.log"
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath (Join-Path $Apps.moss.dir "resources\daemon\moss-core.exe") -ArgumentList "sandbox first-run --owner $Sid --log `"$setupLog`"" -Verb RunAs -WindowStyle Hidden -PassThru -Wait
Get-Content -LiteralPath $setupLog | ForEach-Object { Write-Output "   setup: $_" }
Write-Output "the sandbox's setup: exit $($p.ExitCode) in $([int]$sw.Elapsed.TotalSeconds) s"
if ($p.ExitCode -ne 0) { throw "the sandbox's setup failed" }
foreach ($f in @($notes, (Join-Path $ProgramFilesDir "MOSS Sandbox\$Sid\srt-win.exe"), "$ProgramDataDir\MOSS Sandbox\launcher.json")) {
  if (Test-Path -LiteralPath $f) { Write-Output "made at $((Get-Item -LiteralPath $f -Force).CreationTimeUtc.ToString('HH:mm:ss.fff')): $f" }
}
Get-Content -Raw -LiteralPath "$ProgramDataDir\MOSS Sandbox\launcher.json" | ForEach-Object { Write-Output "the setup's record: $_" }
$pool = Get-Pool
$members = @((Get-Content -Raw -LiteralPath $Marker | ConvertFrom-Json).members)
$groupSid = (Get-LocalGroup -Name "sandbox-runtime-users").SID.Value
$srtKept = Join-Path $env:RUNNER_TEMP "srt-win-kept.exe"
Copy-Item -LiteralPath $Srt $srtKept
Write-Output "what the setup made:"; Compare-Machine $before (Get-Machine) | ForEach-Object { Write-Output "  $("$_".Substring(0, [Math]::Min(220, "$_".Length)))" }
Invoke-BotCommand "before"

Invoke-Uninstaller "moss"
$code = Invoke-Limited "the sandbox's status with MOSS removed and MOSS Code still there" (Join-Path $Apps.code.dir "resources\daemon\moss-core.exe") @("sandbox", "status") 300
if ($code -ne 0) { throw "with one app still installed the sandbox isn't ready any more" }
Invoke-BotCommand "between"

$homeBefore = Get-HomeFiles
Invoke-Uninstaller "code"

# Not the sandbox's: the apps' own data in the person's AppData and the engine's folder of links to their other computers (tree/root.ts).
$kept = @("$ProgramDataDir\MOSS", "$env:LOCALAPPDATA\MOSS", "$env:LOCALAPPDATA\@waifucavemoss-desktop-updater", "$env:LOCALAPPDATA\@waifucavemoss-moss-updater")
function Get-Left { foreach ($d in Compare-Machine $before (Get-Machine)) { if ($kept | Where-Object { $d -eq "folder, not there before: $_" }) { Write-Host "kept, not the sandbox's: $d" } else { $d } } }
$left = @(Get-Left)
Get-Twice | ForEach-Object { Write-Output "after: $_" }
foreach ($m in $pool) {
  $st = & $srtKept status --sublayer-guid $m.sublayer | ConvertFrom-Json
  if ($st.wfp.filters -gt 0) { $left += "network filter, not there before: $($st.wfp.filters) under $($m.sublayer)" }
}
# Entries of the sandbox's accounts or their group on the person's own folders (three levels of the profile, and the whole of the bot's folder).
$sids = @($members | ForEach-Object principalSid) + $groupSid
$places = @(Get-Item -LiteralPath $env:USERPROFILE -Force) + @(Get-ChildItem -LiteralPath $env:USERPROFILE -Force -Depth 2 -ErrorAction SilentlyContinue) + @(Get-ChildItem -LiteralPath (Join-Path $Home1 "scratch") -Force -Recurse -ErrorAction SilentlyContinue)
foreach ($f in $places) {
  $sddl = try { (Get-Acl -LiteralPath $f.FullName).Sddl } catch { "" }
  foreach ($s in $sids) {
    if (-not $sddl.Contains($s)) { continue }
    # A file a bot's command wrote in the bot's own folder is the person's now, with its maker's name still on it: said, and no failure while they can use it.
    if ($f.FullName.StartsWith((Join-Path $Home1 "scratch\")) -and (Get-Content -Raw -LiteralPath $f.FullName -ErrorAction SilentlyContinue)) { Write-Output "a bot's file, readable, made by ${s}: $($f.FullName) $sddl" } else { $left += "access entry of ${s}: $($f.FullName)" }
    break
  }
}
$homeAfter = Get-HomeFiles
$lost = @($homeBefore | Where-Object { $homeAfter -notcontains $_ })
Write-Output "the person's home: $($homeBefore.Count) files before the last uninstall, $($lost.Count) of them gone"
$lost | ForEach-Object { Write-Output "  gone: $_" }
foreach ($d in @("$ProgramDataDir\MOSS Sandbox", "$ProgramFilesDir\MOSS Sandbox", "$ProgramDataDir\sandbox-runtime", "$env:LOCALAPPDATA\sandbox-runtime")) {
  if (Test-Path -LiteralPath $d) { Write-Output "still there: $d"; Get-ChildItem -LiteralPath $d -Recurse -Force | ForEach-Object { Write-Output "  $($_.FullName)$(if (-not $_.PSIsContainer) { " ($($_.Length) bytes)" })" } }
}
# What the launcher still has noted for this person, row by row.
function Show-Notes {
  $db = Join-Path $notes "state.db"
  if (-not (Test-Path -LiteralPath $db)) { return }
  $js = "import{Database}from'bun:sqlite';const d=new Database(process.argv[1],{readonly:true});for(const{name}of d.query('SELECT name FROM sqlite_master WHERE type=\u0027table\u0027').all()){const r=d.query('SELECT * FROM '+name).all();console.log('  noted in '+name+': '+r.length);for(const x of r.slice(0,20))console.log('    '+JSON.stringify(x,(k,v)=>v instanceof Uint8Array?Buffer.from(v).toString('hex'):v))}"
  & bun -e $js $db
}
Show-Notes
& reg.exe query "HKLM\SOFTWARE\sandbox-runtime" /s 2>$null | Where-Object { $_ -ne "" -and $_ -notmatch "Blob" } | ForEach-Object { Write-Output "  registry: $_" }
Write-Output "left in Windows after the last app was removed: $($left.Count)"
$left | ForEach-Object { Write-Output "  LEFT: $_" }
if ($left.Count -gt 0 -or $lost.Count -gt 0) { throw "the last uninstall left $($left.Count) thing(s) of the sandbox's setup and lost $($lost.Count) file(s) of the person's" }
Write-Output "nothing of the sandbox's setup is left, and the person's home is whole"

# What the uninstaller tells a person to do when the sandbox stayed (they answered No, or it failed): with no app installed any more, the engine's copy
# in the home takes it away by the same command. The sandbox is set up once more, by that copy, and removed by it.
function Set-UpAgain {
  $p = Start-Process -FilePath $homeEngine -ArgumentList "sandbox first-run --owner $Sid" -Verb RunAs -WindowStyle Hidden -PassThru -Wait
  if ($p.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $Marker)) { throw "the home's engine didn't set the sandbox up again (exit $($p.ExitCode))" }
}
function Get-Accounts { @(Get-LocalUser | Where-Object { $_.Name -like "moss-sb-*" }) }
Set-UpAgain

# The folder of records with another owner, changed by hand: nothing is removed and the way out is named; given back with that command, it is removed.
$records = "$ProgramDataDir\MOSS Sandbox"
$acl = Get-Acl -LiteralPath $records; $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($Sid)); Set-Acl -LiteralPath $records -AclObject $acl
$code = Invoke-Limited "the same command with the folder's owner changed" $homeEngine @("sandbox", "uninstall") 300
if ($code -ne 6 -or (Get-Accounts).Count -ne 5) { throw "with the folder's owner changed the uninstall exited $code and $((Get-Accounts).Count) accounts are there" }
# With a link in it to a folder of the person's: the command as the page and the dialog give it leaves that one theirs.
$theirFolder = Join-Path $env:RUNNER_TEMP "theirs"; New-Item -ItemType Directory -Force -Path "$theirFolder\inside" | Out-Null
$acl = Get-Acl -LiteralPath "$theirFolder\inside"; $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($Sid)); Set-Acl -LiteralPath "$theirFolder\inside" -AclObject $acl
New-Item -ItemType Junction -Path "$records\link" -Target $theirFolder | Out-Null
$give = (Get-Content -LiteralPath (Join-Path $Root "services/site/content/docs/uninstall.md") | Where-Object { $_ -like "takeown *" })
& cmd.exe /c $give | Out-Null
$insideOwner = (Get-Acl -LiteralPath "$theirFolder\inside").GetOwner([Security.Principal.SecurityIdentifier]).Value
Write-Output "given back: '$give' exit $LASTEXITCODE; the folder: $((Get-Acl -LiteralPath $records).Owner); the person's folder behind the link: $(if ($insideOwner -eq $Sid) { 'still theirs' } else { $insideOwner })"
if ($insideOwner -ne $Sid) { throw "the command took the person's folder behind the link" }
[IO.Directory]::Delete("$records\link")
$code = Invoke-Limited "the command the uninstaller names, with both apps gone" $homeEngine @("sandbox", "uninstall") 900
$left = @(Get-Left)
$left | ForEach-Object { Write-Output "  LEFT: $_" }
if ($code -ne 0 -or $left.Count -gt 0) { throw "the command the uninstaller names exited $code and left $($left.Count) thing(s)" }
Write-Output "the command the uninstaller names leaves nothing either"

# A removal that ends part way (the computer goes off), a new setup, and its removal: the first accounts' entries and profiles go too.
Set-UpAgain
$p = Start-Process -FilePath $homeEngine -ArgumentList "sandbox uninstall --owner $Sid" -Verb RunAs -WindowStyle Hidden -PassThru
for ($i = 0; $i -lt 600 -and (Get-Accounts).Count -gt 4; $i++) { Start-Sleep -Milliseconds 200 }
& taskkill.exe /T /F /PID $p.Id | Out-Null
Write-Output "ended part way: $((Get-Accounts).Count) of 5 accounts are there; the launcher's own list of shut folders: $(@((Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\sandbox-runtime' -Name AmbientDenies -ErrorAction SilentlyContinue).AmbientDenies | Where-Object { $_ }).Count), kept: $(@((Get-Content -Raw -LiteralPath "$records\pool\$Sid\removing.json" | ConvertFrom-Json).shut).Count)"
if ((Get-Accounts).Count -notin 1..4) { throw "the removal wasn't ended part way" }
Set-UpAgain
$code = Invoke-Limited "the removal after a new setup" $homeEngine @("sandbox", "uninstall") 900
$left = @(Get-Left)
$left | ForEach-Object { Write-Output "  LEFT: $_" }
if ($code -ne 0 -or $left.Count -gt 0) { throw "after a removal that ended part way and a new setup, the uninstall exited $code and left $($left.Count) thing(s)" }
Write-Output "nothing is left after a removal that ended part way and a new setup"

# The same, run again with no new setup, as after the computer went off: the entries on the system folders go too.
Set-UpAgain
$p = Start-Process -FilePath $homeEngine -ArgumentList "sandbox uninstall --owner $Sid" -Verb RunAs -WindowStyle Hidden -PassThru
for ($i = 0; $i -lt 1200 -and (Get-Accounts).Count -gt 4; $i++) { Start-Sleep -Milliseconds 50 }
& taskkill.exe /T /F /PID $p.Id | Out-Null
$still = (Get-Accounts).Count
if ($still -notin 1..4) { throw "the removal wasn't ended part way ($still accounts)" }
# The moment that matters: the launcher has emptied its list and MOSS hasn't given it back.
& reg.exe add "HKLM\SOFTWARE\sandbox-runtime" /v AmbientDenies /t REG_MULTI_SZ /d "" /f | Out-Null
$list = @((Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\sandbox-runtime" -Name AmbientDenies).AmbientDenies | Where-Object { $_ })
if ($list.Count -ne 0) { throw "the launcher's list isn't empty" }
Write-Output "ended part way with the launcher's list empty: $still of 5 accounts are there"
$code = Invoke-Limited "the removal run again" $homeEngine @("sandbox", "uninstall") 900
$left = @(Get-Left)
$left | ForEach-Object { Write-Output "  LEFT: $_" }
if ($code -ne 0 -or $left.Count -gt 0) { throw "run again after it ended part way, the uninstall exited $code and left $($left.Count) thing(s)" }
Write-Output "nothing is left after a removal that ended part way and was run again"

# The launcher asked to take away an account that isn't there: a removal that is run again relies on its answer.
$gone = $pool[0]
$said = & $srtKept uninstall --sublayer-guid $gone.sublayer --user $gone.principal 2>&1 | Out-String
Write-Output "srt-win uninstall for an account that isn't there: exit $LASTEXITCODE; $($said.Trim())"

# A record MOSS's setup did not write is not acted on: a folder of the same name that belongs to the person, asked about by both halves.
$theirs = "$ProgramDataDir\MOSS Sandbox"
New-Item -ItemType Directory -Force -Path "$theirs\markers" | Out-Null
Set-Content -LiteralPath "$theirs\markers\$Sid.json" -Value (@{ version = 2; ownerSid = $Sid; members = @() } | ConvertTo-Json -Compress)
foreach ($d in @("$theirs\markers", $theirs)) { $acl = Get-Acl -LiteralPath $d; $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($Sid)); Set-Acl -LiteralPath $d -AclObject $acl }
Write-Output "the person's own folder: $((Get-Acl -LiteralPath $theirs).Sddl)"
foreach ($half in @(@("sandbox", "uninstall"), @("sandbox", "uninstall", "--owner", $Sid))) {
  $code = Invoke-Limited "moss-core $half, with a folder MOSS's setup did not make" $homeEngine $half 300
  if ($code -ne 0) { throw "with no setup of MOSS's, '$half' exited $code" }
  if (-not (Test-Path -LiteralPath "$theirs\markers\$Sid.json") -or (Test-Path -LiteralPath "$ProgramFilesDir\MOSS Sandbox")) { throw "'$half' acted on a record MOSS's setup did not write" }
}
Remove-Item -LiteralPath $theirs -Recurse -Force
Write-Output "a record MOSS's setup did not write is not acted on"
