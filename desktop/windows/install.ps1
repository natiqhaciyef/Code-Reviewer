# Adds Start Menu shortcuts with the Code Reviewer icon:
#   "Code Reviewer"                    – opens the app
#   "Code Reviewer - Analyze Selection" – global hotkey Ctrl+Alt+S (Windows has no ⌘ key)
# Run:  powershell -ExecutionPolicy Bypass -File desktop\windows\install.ps1
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$icon = Join-Path $here 'code-reviewer.ico'
$vbs = Join-Path $here 'launch.vbs'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Code Reviewer'
New-Item -ItemType Directory -Force -Path $menu | Out-Null
$sh = New-Object -ComObject WScript.Shell
function Link($name, $arg, $hotkey) {
  $l = $sh.CreateShortcut((Join-Path $menu "$name.lnk"))
  $l.TargetPath = "$env:WINDIR\System32\wscript.exe"
  $l.Arguments = "`"$vbs`" $arg"
  $l.IconLocation = $icon
  $l.WorkingDirectory = $env:USERPROFILE
  if ($hotkey) { $l.Hotkey = $hotkey }
  $l.Save()
}
Link 'Code Reviewer' 'serve' $null
Link 'Code Reviewer - Analyze Selection' 'snip' 'CTRL+ALT+S'
Write-Host "Installed in $menu. Select code anywhere and press Ctrl+Alt+S."
