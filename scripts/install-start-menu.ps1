# Crée le raccourci Windows "InkFlow" dans le Menu Démarrer de l'utilisateur courant et déclare InkFlow
# dans « Ouvrir avec » pour les PDF (HKCU uniquement : sans droits administrateur, sans changer l'application
# PDF par défaut). Avec -Retirer : supprime le raccourci et ces clés de registre.
param(
    [switch]$Retirer
)
$ErrorActionPreference = 'Stop'

$progId = 'InkFlow.PDF'
$classesRoot = 'Software\Classes'

# Prévient l'explorateur que les associations ont changé (sinon « Ouvrir avec » peut attendre une reconnexion)
function Update-ShellAssociations {
    try {
        Add-Type -Namespace InkFlow -Name Shell -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);' -ErrorAction Stop
        [InkFlow.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
    } catch {
        # Sans effet sur l'enregistrement lui-même
    }
}

if ($Retirer) {
    $startMenuLink = Join-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') 'InkFlow.lnk'
    if (Test-Path $startMenuLink) { Remove-Item -Path $startMenuLink -Force }
    $hkcu = [Microsoft.Win32.Registry]::CurrentUser
    $openWith = $hkcu.OpenSubKey("$classesRoot\.pdf\OpenWithProgids", $true)
    if ($openWith) {
        $openWith.DeleteValue($progId, $false)
        $openWith.Close()
    }
    $hkcu.DeleteSubKeyTree("$classesRoot\$progId", $false)
    Update-ShellAssociations
    Write-Host "Raccourci Menu Démarrer et association « Ouvrir avec » (PDF) retirés."
    return
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$exeCandidates = @(
    (Join-Path $projectRoot 'InkFlow.exe'),
    (Join-Path $projectRoot 'src-tauri\target\release\InkFlow.exe')
)
$exePath = $exeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $exePath) {
    throw "InkFlow.exe introuvable. Lancez d'abord 'npm run tauri:build'."
}

# S'assure que WebView2Loader.dll est présent à côté de InkFlow.exe (requis pour le build MinGW/GNU)
$exeDir = Split-Path -Parent $exePath
$targetDll = Join-Path $exeDir 'WebView2Loader.dll'
$releaseDll = Join-Path $projectRoot 'src-tauri\target\release\WebView2Loader.dll'
if (-not (Test-Path $targetDll) -and (Test-Path $releaseDll)) {
    Copy-Item -Path $releaseDll -Destination $targetDll -Force
}

$iconPath = Join-Path $projectRoot 'src-tauri\icons\icon.ico'
$startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcutPath = Join-Path $startMenuDir 'InkFlow.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $exePath
$shortcut.WorkingDirectory = Split-Path -Parent $exePath
$shortcut.Description = 'InkFlow — Notes manuscrites, stylet Windows Ink & annotation PDF'
if (Test-Path $iconPath) {
    $shortcut.IconLocation = "$iconPath,0"
} else {
    $shortcut.IconLocation = "$exePath,0"
}
$shortcut.Save()

# « Ouvrir avec InkFlow » pour les PDF : ProgID propre à InkFlow + liste « Ouvrir avec » de l'utilisateur.
# Aucune clé UserChoice ni valeur par défaut de .pdf n'est touchée : l'application PDF actuelle reste celle par défaut.
$hkcu = [Microsoft.Win32.Registry]::CurrentUser
$progKey = $hkcu.CreateSubKey("$classesRoot\$progId")
$progKey.SetValue('', 'Document PDF (InkFlow)')
$progKey.Close()
$iconKey = $hkcu.CreateSubKey("$classesRoot\$progId\DefaultIcon")
$iconKey.SetValue('', "$exePath,0")
$iconKey.Close()
$cmdKey = $hkcu.CreateSubKey("$classesRoot\$progId\shell\open\command")
$cmdKey.SetValue('', "`"$exePath`" `"%1`"")
$cmdKey.Close()
$openWithKey = $hkcu.CreateSubKey("$classesRoot\.pdf\OpenWithProgids")
$openWithKey.SetValue($progId, [byte[]]@(), [Microsoft.Win32.RegistryValueKind]::None)
$openWithKey.Close()
Update-ShellAssociations

Write-Host "✅ Raccourci Menu Démarrer créé : $shortcutPath"
Write-Host "   Cible : $exePath"
Write-Host "   Icône : $($shortcut.IconLocation)"
Write-Host "   « Ouvrir avec » (PDF) : InkFlow ajouté pour l'utilisateur courant (retrait : -Retirer)"
