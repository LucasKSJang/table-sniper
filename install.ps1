# Installs table-sniper on Windows, and updates it later. This line in Command Prompt or in PowerShell does either:
#
#   powershell -c "irm https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.ps1 | iex"
#
# It makes a folder called table-sniper in your user folder and puts the bot there, together with a Node of its own from nodejs.org (.node).
# It needs no administrator and no other program. Then it starts the setup, which asks its questions and makes the Table Sniper app.
# Everything is downloaded and put together in another folder next to that one first, and Node is checked against the checksum on nodejs.org.
# So if something goes wrong on the way, things stay as they were. An update leaves data, .env and chrome-profile alone, which hold what is yours.
# The twin for a Mac is install.sh. TS_INSTALL_DIR, TS_INSTALL_CODE and TS_INSTALL_NODE are for the tests, which name places of their own.
#
# Windows as it comes runs no script files, and some commands of PowerShell are such files inside (Get-FileHash, Expand-Archive). The line
# above works all the same, because it hands over text and no file. So this uses none of those commands.

# A script that arrives cut off does nothing, because the last line closes this bracket.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # with its bar, PowerShell takes many times as long for a download
  $folder = if ($env:TS_INSTALL_DIR) { $env:TS_INSTALL_DIR } else { "$env:USERPROFILE\table-sniper" }
  $code = if ($env:TS_INSTALL_CODE) { $env:TS_INSTALL_CODE } else { 'https://github.com/LucasKSJang/table-sniper/archive/refs/heads/main.zip' }
  $from = if ($env:TS_INSTALL_NODE) { $env:TS_INSTALL_NODE } else { 'https://nodejs.org/dist/latest-v24.x' } # the newest Node 24
  $online = 'Check the internet connection, and then paste the line again.'
  $kept = 'Nothing was installed.'
  $work = $null

  function Get-File($what, $url, $file) {
    try { Invoke-WebRequest $url -OutFile $file -UseBasicParsing } catch { throw "$what could not be downloaded. $($_.Exception.GetBaseException().Message)`n$online" }
  }

  # Unpacks an archive next to it, and gives the one folder that is in it.
  function Expand-File($file) {
    [IO.Compression.ZipFile]::ExtractToDirectory($file, "$file.unpacked")
    [IO.Directory]::GetDirectories("$file.unpacked")[0]
  }

  function Get-Sum($file) {
    $stream = [IO.File]::OpenRead($file)
    try { -join ([Security.Cryptography.SHA256]::Create().ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) } finally { $stream.Close() }
  }

  # Moves a file or a folder. A virus scanner can hold a new one for a moment.
  function Move-Path($path, $to) {
    for ($try = 1; ; $try++) {
      try { return [IO.Directory]::Move($path, $to) } catch { if ($try -eq 20) { throw } }
      Start-Sleep -Milliseconds 250
    }
  }

  # package.json tells the bot's folder from any other. An update that was cut off in the middle can have left the folder without it, and
  # then it is the only one with a Node next to the bot.
  function Test-Bot {
    if (Test-Path -LiteralPath "$folder\package.json") { return [IO.File]::ReadAllText("$folder\package.json") -match '"name": *"table-sniper"' }
    (Test-Path -LiteralPath "$folder\src\run.mjs") -and (Test-Path -LiteralPath "$folder\.node\node.exe")
  }

  # The bot is a node.exe that comes from this folder or runs a file in it. With another Node, all that names the folder while the bot
  # waits to start again after a crash is the script that keeps the computer awake. Windows ends that script together with the bot.
  function Wait-ForBot {
    while (Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'powershell.exe'" | Where-Object {
        $_.ExecutablePath -eq "$folder\.node\node.exe" -or $_.CommandLine -match "$([regex]::Escape("$folder\"))(src|scripts)\\" }) {
      Write-Host "`ntable-sniper is running."
      Write-Host 'Close its window, and then press Enter here. ' -NoNewline
      if ($null -eq [Console]::In.ReadLine()) { throw 'table-sniper is still running, so it was not updated.' }
    }
  }

  # Puts everything new in the place of what is there under the same name. When something cannot be moved, all of it goes back.
  function Move-New {
    $moved = @()
    # Stopping in the middle would leave half of each, so Ctrl+C is a key like any other for this moment, and afterwards it is taken away,
    # or it would be an answer to the setup. Only without a keyboard, as in a test, none of that can be done.
    try { [Console]::TreatControlCAsInput = $true } catch { }
    try {
      foreach ($path in [IO.Directory]::GetFileSystemEntries($new)) {
        $name = [IO.Path]::GetFileName($path)
        if ('data', '.env', 'chrome-profile' -contains $name) { continue }
        if (Test-Path -LiteralPath "$folder\$name") { Move-Path "$folder\$name" "$work\old\$name" }
        $moved += $name
        Move-Path $path "$folder\$name"
      }
    } catch {
      $why = $_.Exception.GetBaseException().Message
      foreach ($name in $moved) { if (Test-Path -LiteralPath "$folder\$name") { Move-Path "$folder\$name" "$new\$name" } }
      foreach ($path in [IO.Directory]::GetFileSystemEntries("$work\old")) { Move-Path $path "$folder\$([IO.Path]::GetFileName($path))" }
      throw "The new version could not be put in place. $why`nClose every window that is open in that folder, and then paste the line again."
    } finally {
      try { [Console]::TreatControlCAsInput = $false; while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } } catch { }
    }
  }

  try {
    if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Major -lt 10) { throw 'table-sniper needs Windows 10 or 11 with 64 bits.' }
    $isUpdate = Test-Bot
    if ($isUpdate) {
      $kept = 'Nothing was changed.'
      if (Test-Path -LiteralPath "$folder\.git") {
        throw "You got this table-sniper with Git, so update it in its folder with these lines:`n  cd `"$folder`"`n  git pull`n  npm ci"
      }
      $kept = 'Your table-sniper is as it was.'
      Write-Host "Updating table-sniper in this folder:`n  $folder`nYour restaurants and settings stay as they are."
      Wait-ForBot
    } elseif ((Test-Path -LiteralPath $folder) -and [IO.Directory]::GetFileSystemEntries($folder)) {
      $kept = 'Nothing was changed.'
      throw "There is already a folder with that name, and it holds something else:`n  $folder`nGive it another name, and then paste the line again."
    } else {
      Write-Host "Installing table-sniper in this folder:`n  $folder`nThis takes a minute or two."
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $parent = [IO.Path]::GetDirectoryName($folder)
    # What a run left behind that was cut off, like one whose window was closed. One that is at work right now is younger than a day.
    Get-ChildItem -LiteralPath $parent -Filter '.table-sniper-install-*' -Directory -Force | Where-Object {
      $_.Name -match '-\d+$' -and (Test-Path -LiteralPath "$($_.FullName)\old") -and $_.LastWriteTime -lt (Get-Date).AddDays(-1)
    } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    $work = "$parent\.table-sniper-install-$(Get-Random)"
    [void][IO.Directory]::CreateDirectory("$work\old")

    Write-Host "`nGetting table-sniper."
    Get-File 'table-sniper' $code "$work\code.zip"
    $new = try { Expand-File "$work\code.zip" } catch { }
    if (-not $new -or -not (Test-Path -LiteralPath "$new\scripts\setup.mjs")) { throw 'table-sniper arrived damaged. Paste the line again.' }

    $arch = if ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    Get-File 'Node' "$from/SHASUMS256.txt" "$work\sums"
    $sum, $name = "$([IO.File]::ReadAllLines("$work\sums") -match "^[0-9a-f]{64}  node-v24\.\d+\.\d+-win-$arch\.zip$")" -split ' +'
    if (-not $name) { throw 'The list of versions of Node arrived damaged. Paste the line again.' }
    $node = "$folder\.node"
    $has = try { & "$node\node.exe" -p 'process.version + process.arch' } catch { }
    if ("node-$has" -ne ($name -replace '-win-|\.zip$')) {
      Write-Host 'Getting Node, the program that runs the bot.'
      Get-File 'Node' "$from/$name" "$work\node.zip"
      if ((Get-Sum "$work\node.zip") -ne $sum) { throw 'Node arrived damaged. Paste the line again.' }
      $node = "$new\.node"
      Move-Path (Expand-File "$work\node.zip") $node
    }

    Write-Host 'Getting the packages that the bot needs.'
    $title = try { [Console]::Title } catch { }
    Push-Location -LiteralPath $new
    & "$node\node.exe" "$node\node_modules\npm\bin\npm-cli.js" ci --ignore-scripts --no-audit --no-fund --no-update-notifier --cache "$work\npm" | Out-Null
    Pop-Location
    try { [Console]::Title = $title } catch { } # npm has put its own name there
    if ($LASTEXITCODE) { throw "The packages could not be downloaded. The lines above say why.`n$online" }

    if ($isUpdate) {
      Wait-ForBot
      Move-New
    } else {
      if (Test-Path -LiteralPath $folder) { [IO.Directory]::Delete($folder) }
      Move-Path $new $folder
    }
    $kept = $null
  } catch {
    Write-Host "`n$($_.Exception.GetBaseException().Message)`n$kept"
  } finally {
    if ($work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
  }

  $exit = 1
  if (-not $kept) {
    # Started this way, the setup talks to the window itself. After the & of PowerShell its questions would wait for the end of their line.
    Write-Host ''
    $setup = New-Object Diagnostics.ProcessStartInfo "$folder\.node\node.exe", '-- scripts/setup.mjs --installed'
    $setup.UseShellExecute = $false
    $setup.WorkingDirectory = $folder
    $setup = [Diagnostics.Process]::Start($setup)
    $setup.WaitForExit()
    $exit = $setup.ExitCode
  }
  # In a PowerShell window where only the part between the quotes was pasted, this would close the window.
  if ([Environment]::CommandLine -match '\| *iex') { exit $exit }
}
