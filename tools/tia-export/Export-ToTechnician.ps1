<#
.SYNOPSIS
    Exports a TIA Portal project (blocks, PLC data types, tag tables, hardware, WinCC Comfort/Advanced HMI screens)
    and uploads it to Technician as a new program version.

.DESCRIPTION
    Export-ToTechnician.ps1 removes the manual export work for Technician program versions.

    Sources (choose one):
      -ProjectPath  A TIA Portal project (.ap20, .ap19, .ap18) or project archive (.zap20, .zap19, .zap18).
                    Archives are retrieved into a temporary folder. The project is opened read-only in practice:
                    it is never saved, and it is closed again when the export ends.
      -Attach       Attach to a running TIA Portal instance that has the project open. The user's project is
                    never closed and never saved.
      -FromFolder   Skip TIA Portal: package an existing export folder (PLC_1/Program blocks/..., Hardware/*.aml).
      -WatchFolder  Poll a folder for new or changed project archives (-Pattern, default *.zap20), for example the
                    working folder a version-control system such as octoplant checks versions out to, and run the
                    export for each one.

    HMI devices (WinCC Comfort/Advanced panels, software Siemens.Engineering.Hmi.HmiTarget) are exported next to
    the PLCs: screens (with their folders), screen templates, HMI tag tables, connections, text and graphic lists,
    and (0.8) the pictures of the project graphics collection that screens and graphic lists use.
    WinCC Unified devices are listed as skipped (not supported yet). -NoHmi leaves HMI devices out.

    The export is packaged as one zip (forward-slash entry names, manifest.json at the root) and uploaded with an
    upload token to POST <ApiUrl>/api/machines/<MachineId>/versions.

    STATUS: the TIA Portal Openness part (-ProjectPath, -Attach, -SelfTest, archives in -WatchFolder) follows
    Siemens' documented Openness API but has NOT YET BEEN RUN AGAINST TIA PORTAL. Run -SelfTest on the engineering
    PC first. -FromFolder, packaging, upload and the watch loop are tested.

    READ-ONLY GUARANTEE
      This script never writes anything to the PLC or to the TIA Portal project. It calls no project save, no
      compile, no online connection, no download and no delete of any engineering object. It only opens (or
      attaches to) a project, reads it, exports files into its own output folder and closes what it opened.
      The test suite (tools/tia-export/test/helper.test.ts) checks the script text for such calls.

    Exit codes: 0 = uploaded, or no change since an existing version, or -NoUpload done;
                1 = usage, TIA Portal or export error; 2 = upload failed; 3 = upload token refused (401/403).

.PARAMETER ProjectPath
    Project file (.apNN) or project archive (.zapNN). With -Attach: picks the TIA Portal instance with this project.

.PARAMETER Attach
    Attach to a running TIA Portal instance (with user interface) and export its open project.

.PARAMETER FromFolder
    Package an existing export folder instead of exporting from TIA Portal.

.PARAMETER WatchFolder
    Folder to poll for project archives matching -Pattern.

.PARAMETER Pattern
    File pattern for -WatchFolder. Default *.zap20.

.PARAMETER IntervalSeconds
    Poll interval for -WatchFolder. Default 60.

.PARAMETER SettleSeconds
    A watched file is only processed when it has not been written to for this many seconds. Default 30.

.PARAMETER StateFile
    Where -WatchFolder remembers processed files (path + size + last write time).
    Default %LOCALAPPDATA%\Technician\tia-export\watch-<hash of folder>.json.

.PARAMETER OutDir
    Output folder for the export, the zip and export.log. Default: a new folder under %TEMP%\technician-tia-export.

.PARAMETER ApiUrl
    Technician address, e.g. https://technician.example.com

.PARAMETER MachineId
    The machine's id in Technician (shown with the upload token).

.PARAMETER Token
    Upload token. Default: environment variable TECHNICIAN_UPLOAD_TOKEN. Never written to the console or log.

.PARAMETER Label
    Version label. Default "<project> <yyyy-MM-dd HH:mm>".

.PARAMETER ConfirmOnline
    Tell Technician that you compared the project with the CPU in TIA Portal (online/offline compare) and they
    are equal. Asks for confirmation unless -Force is given.

.PARAMETER Force
    Skip the -ConfirmOnline question (unattended use).

.PARAMETER NoUpload
    Export and package only.

.PARAMETER NoHmi
    Do not export HMI devices (with -FromFolder: leave HMI device folders out of the zip).

.PARAMETER SelfTest
    Check the engineering PC: 64-bit PowerShell, TIA Portal Openness found, membership of the
    "Siemens TIA Openness" group, and (with -ProjectPath or -Attach) that the project opens and PLCs, blocks,
    HMI devices and screens can be counted. Nothing is exported or uploaded. With -ApiUrl also checks that Technician answers.

.PARAMETER TiaVersion
    Use this TIA Portal version (e.g. V19) instead of choosing automatically.

.EXAMPLE
    .\Export-ToTechnician.ps1 -SelfTest -ProjectPath 'D:\Projects\Line1\Line1.ap20'

.EXAMPLE
    $env:TECHNICIAN_UPLOAD_TOKEN = '<token>'
    .\Export-ToTechnician.ps1 -ProjectPath 'D:\Archive\Line1.zap20' -ApiUrl https://technician.example.com -MachineId 3f2c...

.EXAMPLE
    .\Export-ToTechnician.ps1 -Attach -ApiUrl https://technician.example.com -MachineId 3f2c... -ConfirmOnline

.EXAMPLE
    .\Export-ToTechnician.ps1 -FromFolder 'D:\Exports\Line1' -NoUpload -OutDir 'D:\Exports\out'

.EXAMPLE
    .\Export-ToTechnician.ps1 -WatchFolder 'D:\octoplant\Line1' -Pattern '*.zap20' -IntervalSeconds 300 -ApiUrl https://technician.example.com -MachineId 3f2c...

.NOTES
    Windows PowerShell 5.1, 64-bit. Tool version 0.8.1.
#>
[CmdletBinding()]
param(
    [string]$ProjectPath,
    [switch]$Attach,
    [string]$FromFolder,
    [string]$WatchFolder,
    [string]$Pattern = '*.zap20',
    [ValidateRange(1, 86400)][int]$IntervalSeconds = 60,
    [ValidateRange(0, 86400)][int]$SettleSeconds = 30,
    [string]$StateFile,
    [string]$OutDir,
    [string]$ApiUrl,
    [string]$MachineId,
    [string]$Token,
    [string]$Label,
    [switch]$ConfirmOnline,
    [switch]$Force,
    [switch]$NoUpload,
    [switch]$NoHmi,
    [switch]$SelfTest,
    [string]$TiaVersion,
    # Test hook: run one poll of -WatchFolder and exit.
    [Parameter(DontShow = $true)][switch]$WatchOnce
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script:ToolVersion = '0.8.1'
$script:LogPath = $null
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:OpennessDir = $null

# ============================================================================================ logging and helpers

function Write-Log {
    param([string]$Message, [ValidateSet('INFO', 'WARN', 'ERROR')][string]$Level = 'INFO')
    $line = '{0} {1} {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level, $Message
    if ($Level -eq 'ERROR') { [Console]::Error.WriteLine($Message) }
    elseif ($Level -eq 'WARN') { Write-Host "WARNING: $Message" }
    else { Write-Host $Message }
    if ($script:LogPath) { [System.IO.File]::AppendAllText($script:LogPath, $line + [Environment]::NewLine, $script:Utf8NoBom) }
}

function Initialize-OutDir {
    param([string]$Path)
    if (-not $Path) {
        $Path = Join-Path (Join-Path $env:TEMP 'technician-tia-export') ((Get-Date).ToString('yyyyMMdd-HHmmss') + '-' + $PID)
    }
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
    $full = (Resolve-Path -LiteralPath $Path).ProviderPath
    $script:LogPath = Join-Path $full 'export.log'
    return $full
}

function Get-ShortHash {
    param([string]$Text, [int]$Length = 8)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text)) } finally { $sha.Dispose() }
    return (-join ($bytes | ForEach-Object { $_.ToString('x2') })).Substring(0, $Length)
}

<#
 Make one name safe as a Windows file or folder name: invalid characters (\ / : * ? " < > | and control
 characters) become "_", trailing dots and spaces are removed, reserved device names get a "_" suffix, and long
 names are cut with a short hash so they stay unique.
#>
function ConvertTo-SafeFileName {
    param([string]$Name, [int]$MaxLength = 60)
    $invalid = [System.IO.Path]::GetInvalidFileNameChars()
    $sb = New-Object System.Text.StringBuilder
    foreach ($ch in $Name.ToCharArray()) {
        if (($invalid -contains $ch) -or [char]::IsControl($ch)) { [void]$sb.Append('_') } else { [void]$sb.Append($ch) }
    }
    $safe = $sb.ToString().Trim().TrimEnd('.', ' ')
    if (-not $safe) { $safe = '_' }
    if ($safe -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$') { $safe = $safe + '_' }
    if ($safe.Length -gt $MaxLength) { $safe = $safe.Substring(0, $MaxLength - 9).TrimEnd('.', ' ') + '~' + (Get-ShortHash $Name) }
    return $safe
}

<#
 Build a unique, safe file path "<root>\<segments...>\<name>.xml". Keeps the full path under 250 characters
 (Windows PowerShell 5.1 has no long-path support by default) by shortening group folders first.
#>
function Get-ExportFilePath {
    param([string]$Root, [string[]]$Segments, [string]$Name, [string]$Extension, [hashtable]$Used)
    $safeSegments = @($Segments | Where-Object { $_ } | ForEach-Object { ConvertTo-SafeFileName $_ })
    $baseName = ConvertTo-SafeFileName $Name
    $dir = $Root
    foreach ($s in $safeSegments) { $dir = Join-Path $dir $s }
    $candidate = Join-Path $dir ($baseName + $Extension)
    if ($candidate.Length -gt 250 -and $safeSegments.Count -gt 2) {
        # Keep "<PLC>\<section>" and fold the group path into one short hashed folder.
        $dir = Join-Path (Join-Path (Join-Path $Root $safeSegments[0]) $safeSegments[1]) ('g~' + (Get-ShortHash (($Segments | Select-Object -Skip 2) -join '/')))
        $candidate = Join-Path $dir ($baseName + $Extension)
    }
    if ($candidate.Length -gt 250) {
        $baseName = ConvertTo-SafeFileName $Name -MaxLength 24
        $candidate = Join-Path $dir ($baseName + $Extension)
    }
    $n = 2
    while ($Used.ContainsKey($candidate.ToLowerInvariant())) {
        $candidate = Join-Path $dir ('{0}~{1}{2}' -f $baseName, $n, $Extension)
        $n++
    }
    $Used[$candidate.ToLowerInvariant()] = $true
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    return $candidate
}

function Write-JsonFile {
    param([string]$Path, $Object)
    [System.IO.File]::WriteAllText($Path, ($Object | ConvertTo-Json -Depth 6), $script:Utf8NoBom)
}

# ============================================================================================ TIA Portal Openness
# NOT YET RUN AGAINST TIA PORTAL. Written from Siemens' Openness documentation (V18-V20); test with -SelfTest.

<#
 Find Siemens.Engineering.dll through the registry:
 HKLM:\SOFTWARE\Siemens\Automation\Openness\<20.0>\PublicAPI\<20.0.0>  value 'Siemens.Engineering' = dll path.
#>
function Find-TiaOpenness {
    param([string]$Preferred)
    $root = 'HKLM:\SOFTWARE\Siemens\Automation\Openness'
    $found = @()
    if (Test-Path $root) {
        foreach ($verKey in Get-ChildItem $root -ErrorAction SilentlyContinue) {
            $api = Join-Path $verKey.PSPath 'PublicAPI'
            if (-not (Test-Path $api)) { continue }
            foreach ($apiKey in Get-ChildItem $api -ErrorAction SilentlyContinue) {
                $dll = (Get-ItemProperty -Path $apiKey.PSPath -ErrorAction SilentlyContinue).'Siemens.Engineering'
                if ($dll -and (Test-Path -LiteralPath $dll)) {
                    $major = [int](($verKey.PSChildName -split '\.')[0])
                    $found += [pscustomobject]@{ Major = $major; Version = "V$major"; ApiVersion = $apiKey.PSChildName; Dll = $dll }
                }
            }
        }
    }
    if (-not $found) { return $null }
    if ($Preferred) {
        $match = @($found | Where-Object { $_.Version -eq $Preferred } | Sort-Object ApiVersion -Descending)
        if ($match) { return $match[0] }
    }
    # V20 first, then the newest other version.
    $v20 = @($found | Where-Object { $_.Major -eq 20 } | Sort-Object ApiVersion -Descending)
    if ($v20) { return $v20[0] }
    return @($found | Sort-Object Major, ApiVersion -Descending)[0]
}

function Get-TiaType {
    param([string]$Name)
    foreach ($asm in [AppDomain]::CurrentDomain.GetAssemblies()) {
        if ($asm.GetName().Name -like 'Siemens.Engineering*') {
            $t = $asm.GetType($Name, $false)
            if ($t) { return $t }
        }
    }
    throw "Openness type $Name not found"
}

function Import-TiaOpenness {
    param($Openness)
    if (-not [Environment]::Is64BitProcess) { throw 'TIA Portal Openness needs 64-bit Windows PowerShell (not the x86 one).' }
    $script:OpennessDir = Split-Path -Parent $Openness.Dll
    # Siemens.Engineering.dll loads further Siemens.Engineering.*.dll from its own folder. The handler is a small
    # compiled class (not a script block): .NET may raise AssemblyResolve on threads without a PowerShell runspace.
    if (-not ('TechnicianOpennessResolver' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Reflection;
public static class TechnicianOpennessResolver {
    private static string dir;
    public static void Register(string folder) {
        if (dir != null) return;
        dir = folder;
        AppDomain.CurrentDomain.AssemblyResolve += Resolve;
    }
    private static Assembly Resolve(object sender, ResolveEventArgs e) {
        string name = new AssemblyName(e.Name).Name;
        if (!name.StartsWith("Siemens.Engineering", StringComparison.OrdinalIgnoreCase)) return null;
        string path = Path.Combine(dir, name + ".dll");
        return File.Exists(path) ? Assembly.LoadFrom(path) : null;
    }
}
'@
    }
    [TechnicianOpennessResolver]::Register($script:OpennessDir)
    [void][System.Reflection.Assembly]::LoadFrom($Openness.Dll)
    Write-Log "Loaded TIA Portal Openness $($Openness.Version) ($($Openness.ApiVersion)) from $($Openness.Dll)"
}

<# Generic GetService<T>() through reflection (PowerShell cannot call generic methods directly). #>
function Get-TiaService {
    param($Object, [string]$TypeName)
    $type = Get-TiaType $TypeName
    $method = $null
    try { $method = (Get-TiaType 'Siemens.Engineering.IEngineeringServiceProvider').GetMethod('GetService') } catch { $method = $null }
    if (-not $method) {
        $method = $Object.GetType().GetMethods() | Where-Object { $_.Name -eq 'GetService' -and $_.IsGenericMethodDefinition } | Select-Object -First 1
    }
    if (-not $method) { return $null }
    return $method.MakeGenericMethod($type).Invoke($Object, $null)
}

function Test-OpennessGroup {
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    foreach ($g in $id.Groups) {
        try { $name = $g.Translate([System.Security.Principal.NTAccount]).Value } catch { continue }
        if ($name -match '\\Siemens TIA Openness$' -or $name -eq 'Siemens TIA Openness') { return $true }
    }
    return $false
}

<#
 Why the current sign-in is not in the Openness group, read from the local group (no admin rights needed):
 the group does not exist (Openness not installed), the user is listed (added after this sign-in), or not listed.
#>
function Get-OpennessGroupAdvice {
    $me = "$env:USERDOMAIN\$env:USERNAME"
    $members = $null
    try {
        $members = @(Get-LocalGroupMember -Group 'Siemens TIA Openness' -ErrorAction Stop | ForEach-Object { $_.Name })
    } catch [Microsoft.PowerShell.Commands.GroupNotFoundException] {
        return "The local group 'Siemens TIA Openness' does not exist: TIA Portal Openness is not fully installed. Run the TIA Portal setup again with the TIA Openness option."
    } catch {
        # Get-LocalGroupMember fails on groups with orphaned domain members; fall back to net.exe output.
        $out = & net.exe localgroup 'Siemens TIA Openness' 2>&1
        if ($LASTEXITCODE -ne 0) {
            return "The local group 'Siemens TIA Openness' could not be read ($(@($out)[0])). It may not exist: check the TIA Openness installation."
        }
        $members = @($out | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
    }
    $listed = @($members | Where-Object { $_ -ieq $me -or $_ -ieq $env:USERNAME -or $_ -like "*\$env:USERNAME" }).Count -gt 0
    if ($listed) {
        return "$me is listed in the group, but this Windows sign-in started before it was added. Sign out of Windows and back in, then run -SelfTest again."
    }
    return "$me is not in the group. Add it as administrator (net localgroup ""Siemens TIA Openness"" ""$me"" /add) or ask IT, then sign out of Windows and back in."
}

<#
 Open the source in TIA Portal. Returns @{ Tia; Project; OwnsTia; OwnsProject; TempDir; Name }.
 -Attach: attaches to a running instance and never closes its project.
#>
function Open-TiaSource {
    param([string]$Path, [switch]$AttachToRunning)
    $tiaPortalType = Get-TiaType 'Siemens.Engineering.TiaPortal'
    $ctx = @{ Tia = $null; Project = $null; OwnsTia = $false; OwnsProject = $false; TempDir = $null; Name = $null }

    if ($AttachToRunning) {
        $processes = @($tiaPortalType::GetProcesses())
        if (-not $processes) { throw 'No running TIA Portal instance found to attach to.' }
        $chosen = $null
        foreach ($p in $processes) {
            $pp = $null
            try { if ($p.ProjectPath) { $pp = $p.ProjectPath.FullName } } catch { $pp = $null }
            if ($Path) { if ($pp -and ($pp -eq (Resolve-Path -LiteralPath $Path).ProviderPath)) { $chosen = $p; break } }
            elseif ($pp) { $chosen = $p; break }
        }
        if (-not $chosen) { throw 'No running TIA Portal instance has the requested project open.' }
        Write-Log "Attaching to TIA Portal process $($chosen.Id) ($($chosen.ProjectPath.FullName))"
        $ctx.Tia = $chosen.Attach()
        $ctx.OwnsTia = $false   # Dispose() only detaches; the user's TIA Portal keeps running.
        $ctx.Project = @($ctx.Tia.Projects)[0]
        if (-not $ctx.Project) { throw 'The attached TIA Portal instance has no project open.' }
        $ctx.Name = $ctx.Project.Name
        return $ctx
    }

    $full = (Resolve-Path -LiteralPath $Path).ProviderPath
    $mode = (Get-TiaType 'Siemens.Engineering.TiaPortalMode')::WithoutUserInterface
    Write-Log 'Starting TIA Portal without user interface (this can take a minute)'
    $ctx.Tia = New-Object -TypeName $tiaPortalType.FullName -ArgumentList $mode
    $ctx.OwnsTia = $true
    try {
        if ($full -match '\.zap\d+$') {
            $ctx.TempDir = Join-Path $env:TEMP ('tia-retrieve-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
            New-Item -ItemType Directory -Path $ctx.TempDir | Out-Null
            Write-Log "Retrieving archive into $($ctx.TempDir)"
            $file = New-Object System.IO.FileInfo($full)
            $target = New-Object System.IO.DirectoryInfo($ctx.TempDir)
            try {
                $ctx.Project = $ctx.Tia.Projects.Retrieve($file, $target)
            } catch {
                # Archive from an older TIA Portal version: upgrade the retrieved copy in the temp folder only.
                if ($ctx.Tia.Projects.GetType().GetMethod('RetrieveWithUpgrade')) {
                    Write-Log "Retrieve failed ($($_.Exception.Message)); retrying with upgrade of the temporary copy" 'WARN'
                    $ctx.Project = $ctx.Tia.Projects.RetrieveWithUpgrade($file, $target)
                } else { throw }
            }
        } else {
            Write-Log "Opening project $full (it will not be saved)"
            $ctx.Project = $ctx.Tia.Projects.Open((New-Object System.IO.FileInfo($full)))
        }
        $ctx.OwnsProject = $true
        $ctx.Name = $ctx.Project.Name
    } catch {
        Close-TiaSource $ctx
        throw
    }
    return $ctx
}

<# Close only what this script opened. The project is closed without saving. #>
function Close-TiaSource {
    param($Ctx)
    if (-not $Ctx) { return }
    if ($Ctx.Project -and $Ctx.OwnsProject) {
        try { $Ctx.Project.Close() } catch { Write-Log "Closing the project failed: $($_.Exception.Message)" 'WARN' }
    }
    if ($Ctx.Tia) {
        try { $Ctx.Tia.Dispose() } catch { Write-Log "Releasing TIA Portal failed: $($_.Exception.Message)" 'WARN' }
    }
    if ($Ctx.TempDir -and (Test-Path -LiteralPath $Ctx.TempDir)) {
        Remove-Item -LiteralPath $Ctx.TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Get-ProjectDevices {
    param($Project)
    $list = New-Object System.Collections.ArrayList
    $add = { param($devs) foreach ($d in $devs) { if (-not $list.Contains($d)) { [void]$list.Add($d) } } }
    & $add $Project.Devices
    try { & $add $Project.UngroupedDevicesGroup.Devices } catch { }
    $stack = New-Object System.Collections.Stack
    foreach ($g in $Project.DeviceGroups) { $stack.Push($g) }
    while ($stack.Count) {
        $g = $stack.Pop()
        & $add $g.Devices
        foreach ($sub in $g.Groups) { $stack.Push($sub) }
    }
    return , $list
}

<# All PlcSoftware objects in the project: DeviceItem -> SoftwareContainer -> Software is PlcSoftware. #>
function Get-PlcSoftwareList {
    param($Project)
    $plcType = Get-TiaType 'Siemens.Engineering.SW.PlcSoftware'
    $result = New-Object System.Collections.ArrayList
    foreach ($device in (Get-ProjectDevices $Project)) {
        $stack = New-Object System.Collections.Stack
        foreach ($di in $device.DeviceItems) { $stack.Push($di) }
        while ($stack.Count) {
            $item = $stack.Pop()
            $sc = $null
            try { $sc = Get-TiaService $item 'Siemens.Engineering.HW.Features.SoftwareContainer' } catch { $sc = $null }
            if ($sc -and $sc.Software -and $plcType.IsInstanceOfType($sc.Software)) { [void]$result.Add($sc.Software) }
            foreach ($child in $item.DeviceItems) { $stack.Push($child) }
        }
    }
    return , $result
}

<#
 Walk a group tree (BlockGroup, TypeGroup, TagTableGroup; for HMI ScreenFolder, ScreenTemplateFolder, TagFolder
 with -GroupsProperty 'Folders'). Calls $OnItem with (item, groupPath[]) for each item in $ItemsProperty
 ('Blocks', 'Types', 'TagTables', 'Screens', 'ScreenTemplates'), recursing through the sub-folders.
#>
function Invoke-GroupWalk {
    param($Group, [string]$ItemsProperty, [string[]]$Path, [scriptblock]$OnItem, [string]$GroupsProperty = 'Groups')
    if (-not $Group) { return }
    foreach ($item in $Group.$ItemsProperty) { & $OnItem $item $Path }
    foreach ($sub in $Group.$GroupsProperty) { Invoke-GroupWalk $sub $ItemsProperty (@($Path) + $sub.Name) $OnItem $GroupsProperty }
}

<#
 Export one PlcSoftware (or one software unit: -PlcName = its PLC, -Prefix = 'Software units', '<unit>').
 Know-how protected blocks, system blocks and blocks whose export throws are recorded in $Skipped.
#>
function Export-PlcSoftware {
    param($Plc, [string]$Root, [hashtable]$Used, [System.Collections.ArrayList]$Skipped, [string]$PlcName, [string[]]$Prefix = @())
    $opts = (Get-TiaType 'Siemens.Engineering.ExportOptions')::WithDefaults
    $plcName = $PlcName
    if (-not $plcName) { $plcName = $Plc.Name }
    $counts = @{ blocks = 0; types = 0; tagTables = 0 }
    $base = @($plcName) + @($Prefix | Where-Object { $_ })

    $exportOne = {
        param($obj, [string[]]$segments, [string]$kind)
        $path = Get-ExportFilePath -Root $Root -Segments $segments -Name $obj.Name -Extension '.xml' -Used $Used
        try {
            [void]$obj.Export((New-Object System.IO.FileInfo($path)), $opts)
            $counts[$kind]++
        } catch {
            $msg = $_.Exception.Message
            if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
            [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $plcName; name = $obj.Name; reason = "export error: $msg" })
            Write-Log "Skipped $plcName/$($obj.Name): $msg" 'WARN'
        }
    }

    # Program blocks (user groups preserved as folders).
    Invoke-GroupWalk $Plc.BlockGroup 'Blocks' @() {
        param($block, $groupPath)
        $protected = $false
        try { $protected = [bool]$block.IsKnowHowProtected } catch { $protected = $false }
        if ($protected) {
            [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $plcName; name = $block.Name; reason = 'know-how protected' })
            return
        }
        & $exportOne $block (@($base) + 'Program blocks' + @($groupPath)) 'blocks'
    }
    # System blocks (e.g. "Program resources", generated F-blocks) are recorded, not exported.
    try {
        foreach ($sys in $Plc.BlockGroup.SystemBlockGroups) {
            Invoke-GroupWalk $sys 'Blocks' @() {
                param($block, $groupPath)
                [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $plcName; name = $block.Name; reason = 'system block' })
            }
        }
    } catch { }

    # PLC data types (system types are not exported).
    if ($Plc.PSObject.Properties['TypeGroup'] -and $Plc.TypeGroup) {
        Invoke-GroupWalk $Plc.TypeGroup 'Types' @() {
            param($type, $groupPath)
            & $exportOne $type (@($base) + 'PLC data types' + @($groupPath)) 'types'
        }
    }

    # PLC tag tables.
    if ($Plc.PSObject.Properties['TagTableGroup'] -and $Plc.TagTableGroup) {
        Invoke-GroupWalk $Plc.TagTableGroup 'TagTables' @() {
            param($table, $groupPath)
            & $exportOne $table (@($base) + 'PLC tags' + @($groupPath)) 'tagTables'
        }
    }

    return [pscustomobject][ordered]@{ name = $plcName; blocks = $counts.blocks; types = $counts.types; tagTables = $counts.tagTables }
}

# ============================================================================================ HMI (WinCC Comfort/Advanced)
# NOT YET RUN AGAINST TIA PORTAL. Written from Siemens' Openness documentation (HmiTarget, V14-V20).

<# An engineering attribute as a string, through GetAttribute() or a property; $null when it has none. #>
function Get-TiaAttribute {
    param($Object, [string]$Name)
    if (-not $Object) { return $null }
    try { $v = $Object.GetAttribute($Name); if ($null -ne $v -and "$v") { return [string]$v } } catch { }
    try { if ($Object.PSObject.Properties[$Name]) { $v = $Object.$Name; if ($null -ne $v -and "$v") { return [string]$v } } } catch { }
    return $null
}

<#
 All HMI devices: DeviceItem -> SoftwareContainer -> Software is Siemens.Engineering.Hmi.HmiTarget (WinCC Comfort,
 Advanced, RT). WinCC Unified software (Siemens.Engineering.HmiUnified.*) is returned with Unified = $true so it
 can be listed as skipped. Returns objects { Name; Target; Device; Item; Unified }; Name is the device name.
#>
function Get-HmiTargetList {
    param($Project)
    $hmiType = $null
    try { $hmiType = Get-TiaType 'Siemens.Engineering.Hmi.HmiTarget' } catch { $hmiType = $null }
    $result = New-Object System.Collections.ArrayList
    $names = @{}
    foreach ($device in (Get-ProjectDevices $Project)) {
        $stack = New-Object System.Collections.Stack
        foreach ($di in $device.DeviceItems) { $stack.Push($di) }
        while ($stack.Count) {
            $item = $stack.Pop()
            $sc = $null
            try { $sc = Get-TiaService $item 'Siemens.Engineering.HW.Features.SoftwareContainer' } catch { $sc = $null }
            if ($sc -and $sc.Software) {
                $sw = $sc.Software
                $isComfort = [bool]($hmiType -and $hmiType.IsInstanceOfType($sw))
                $isUnified = $sw.GetType().FullName -like 'Siemens.Engineering.HmiUnified*'
                if ($isComfort -or $isUnified) {
                    $name = $device.Name
                    if ($names.ContainsKey($name.ToLowerInvariant())) { $name = $sw.Name }   # PC station with several runtimes
                    $names[$name.ToLowerInvariant()] = $true
                    [void]$result.Add([pscustomobject]@{ Name = $name; Target = $sw; Device = $device; Item = $item; Unified = [bool]$isUnified })
                }
            }
            foreach ($child in $item.DeviceItems) { $stack.Push($child) }
        }
    }
    return , $result
}

<# Device type, order number and firmware of an HMI device: from the item with the software, else its device items. #>
function Get-HmiDeviceInfo {
    param($Hmi)
    $info = @{ Name = $Hmi.Name; TypeName = $null; OrderNumber = $null; Firmware = $null }
    $candidates = @($Hmi.Item) + @($Hmi.Device.DeviceItems) + @($Hmi.Device)
    foreach ($c in $candidates) {
        if (-not $c) { continue }
        $order = Get-TiaAttribute $c 'OrderNumber'
        if (-not $order) {
            # TypeIdentifier "OrderNumber:6AV2 124-0GC01-0AX0/17.0.0.0"
            $tid = Get-TiaAttribute $c 'TypeIdentifier'
            if ($tid -and $tid -match '^OrderNumber:([^/]+)') { $order = $Matches[1] }
        }
        if ($order) {
            $info.OrderNumber = $order
            $info.TypeName = Get-TiaAttribute $c 'TypeName'
            $info.Firmware = Get-TiaAttribute $c 'FirmwareVersion'
            break
        }
    }
    return $info
}

<# "<HMI>/device.xml": what Openness knows about the device outside the screen exports (Technician's own format). #>
function Write-HmiDeviceFile {
    param([string]$Path, [hashtable]$Info)
    $lines = @('<?xml version="1.0" encoding="utf-8"?>', '<!-- Written by the Technician export helper (not by TIA Portal). -->', '<TechnicianHmiDevice>')
    foreach ($k in 'Name', 'TypeName', 'OrderNumber', 'Firmware') {
        if ($Info[$k]) { $lines += ('  <{0}>{1}</{0}>' -f $k, [System.Security.SecurityElement]::Escape([string]$Info[$k])) }
    }
    $lines += '</TechnicianHmiDevice>'
    [System.IO.File]::WriteAllText($Path, (($lines -join "`n") + "`n"), $script:Utf8NoBom)
}

<# Names of the project graphics an exported HMI device links: <Picture>/<Graphic> links in screens, templates and graphic lists. #>
function Get-HmiPictureNames {
    param([string]$DeviceDir)
    $names = New-Object 'System.Collections.Generic.SortedSet[string]'
    if (-not (Test-Path -LiteralPath $DeviceDir)) { return , $names }
    foreach ($f in (Get-ChildItem -LiteralPath $DeviceDir -Recurse -File -Filter '*.xml')) {
        $text = [System.IO.File]::ReadAllText($f.FullName)
        foreach ($m in [regex]::Matches($text, '<(Picture|Graphic)\s+TargetID="@OpenLink">\s*<Name>([^<]+)</Name>')) {
            [void]$names.Add([System.Net.WebUtility]::HtmlDecode($m.Groups[2].Value).Trim())
        }
    }
    return , $names
}

<# A graphic of the project graphics collection by name; searches graphic folders too when Openness offers them. #>
function Find-TiaGraphic {
    param($Composition, [string]$Name, $Folders = $null)
    if ($Composition) {
        try { $g = $Composition.Find($Name); if ($g) { return $g } } catch { }
        foreach ($x in $Composition) { if ($x.Name -eq $Name) { return $x } }
    }
    if ($Folders) {
        foreach ($folder in $Folders) {
            $sub = $null; $subFolders = $null
            try { $sub = $folder.Graphics } catch { }
            try { $subFolders = $folder.Folders } catch { }
            $g = Find-TiaGraphic -Composition $sub -Name $Name -Folders $subFolders
            if ($g) { return $g }
        }
    }
    return $null
}

<#
 Exports one project graphic into $Dir. The Export signature differs between TIA versions (V14 docs: Export(DirectoryInfo,
 ExportOptions); later versions export to a FileInfo, an XML file with the picture files next to it). So this asks the
 object which Export methods it has and calls the first whose parameters it can fill: a DirectoryInfo ($Dir), a
 FileInfo ($Dir\<name>.xml) and ExportOptions. Only methods named exactly "Export" are ever called. When none works,
 the error lists the signatures TIA offered, so the next fix needs no guess.
#>
function Invoke-GraphicExport {
    param($Graphic, [string]$Dir, [string]$BaseName, $Options)
    $obj = if ($Graphic -is [System.Management.Automation.PSObject]) { $Graphic.psobject.BaseObject } else { $Graphic }
    $exportMethods = @($obj.GetType().GetMethods() | Where-Object { $_.Name -ceq 'Export' } | Sort-Object { - $_.GetParameters().Count })
    if (-not $exportMethods.Count) { throw "this TIA version offers no Export method on $($obj.GetType().FullName)" }
    $errors = New-Object System.Collections.ArrayList
    foreach ($m in $exportMethods) {
        $callArgs = New-Object System.Collections.ArrayList
        $fits = $true
        foreach ($p in $m.GetParameters()) {
            $t = $p.ParameterType
            if ($t -eq [System.IO.DirectoryInfo]) { [void]$callArgs.Add((New-Object System.IO.DirectoryInfo($Dir))) }
            elseif ($t -eq [System.IO.FileInfo]) { [void]$callArgs.Add((New-Object System.IO.FileInfo((Join-Path $Dir ($BaseName + '.xml'))))) }
            elseif ($t.FullName -eq 'Siemens.Engineering.ExportOptions') { [void]$callArgs.Add($Options) }
            else { $fits = $false; break }
        }
        if (-not $fits) { continue }
        try {
            [void]$m.Invoke($obj, [object[]]$callArgs.ToArray())
            Write-Log "  picture export used $m"
            return
        } catch {
            $e = $_.Exception
            while ($e.InnerException) { $e = $e.InnerException }
            [void]$errors.Add("$m -> $($e.Message)")
        }
    }
    $offered = ($exportMethods | ForEach-Object { $_.ToString() }) -join '; '
    if ($errors.Count) { throw "Export failed: $($errors -join ' | ')" }
    throw "no Export method with parameters this script can fill (offered: $offered)"
}

<# EMF / WMF cannot be shown in a browser: render it to a PNG next to it (System.Drawing, Windows). #>
function Convert-MetafileToPng {
    param([string]$Source, [string]$Target)
    Add-Type -AssemblyName System.Drawing
    $img = [System.Drawing.Image]::FromFile($Source)
    try {
        $w = [Math]::Max(1, [Math]::Min(4096, $img.Width)); $h = [Math]::Max(1, [Math]::Min(4096, $img.Height))
        $bmp = New-Object System.Drawing.Bitmap $w, $h
        try {
            $gfx = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $gfx.Clear([System.Drawing.Color]::Transparent)
                $gfx.DrawImage($img, 0, 0, $w, $h)
            } finally { $gfx.Dispose() }
            $bmp.Save($Target, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $bmp.Dispose() }
    } finally { $img.Dispose() }
}

<#
 v0.8: the pictures an HMI device uses, from the project graphics collection, into "<HMI>/Graphics/":
   <safe name>.<ext> per graphic (en-US variant preferred), a PNG next to EMF / WMF, and graphics.json mapping each
   file to the graphic's real name. Pictures that cannot be found or exported are recorded in $Skipped.
#>
function Export-HmiGraphics {
    param($Project, [string]$HmiName, [string]$Root, [hashtable]$Used, [System.Collections.ArrayList]$Skipped)
    $deviceDir = Join-Path $Root (ConvertTo-SafeFileName $HmiName)
    $names = Get-HmiPictureNames $deviceDir
    if ($names.Count -eq 0) { return 0 }
    $opts = (Get-TiaType 'Siemens.Engineering.ExportOptions')::WithDefaults
    $composition = $null; $folders = $null
    try { $composition = $Project.Graphics } catch { }
    foreach ($p in 'GraphicFolders', 'GraphicsFolders') { try { if ($Project.PSObject.Properties[$p]) { $folders = $Project.$p } } catch { } }
    if (-not $composition -and -not $folders) {
        [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $HmiName; name = 'graphics'; reason = 'Project graphics not available in this Openness version' })
        return 0
    }
    $index = New-Object System.Collections.ArrayList
    $count = 0
    foreach ($name in $names) {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('technician-gfx-' + [guid]::NewGuid().ToString('N'))
        try {
            $g = Find-TiaGraphic -Composition $composition -Name $name -Folders $folders
            if (-not $g) { throw 'not found in the project graphics' }
            New-Item -ItemType Directory -Path $tmp -Force | Out-Null
            Invoke-GraphicExport -Graphic $g -Dir $tmp -BaseName (ConvertTo-SafeFileName $name) -Options $opts
            $images = @(Get-ChildItem -LiteralPath $tmp -Recurse -File | Where-Object { $_.Extension -match '^\.(png|jpe?g|gif|bmp|svg|ico|emf|wmf|webp)$' })
            if (-not $images.Count) {
                $written = @(Get-ChildItem -LiteralPath $tmp -Recurse -File | ForEach-Object { $_.Name }) -join ', '
                throw "the export wrote no picture file (wrote: $(if ($written) { $written } else { 'nothing' }))"
            }
            # one language variant: en-US if there is one, else the first
            $pick = @($images | Where-Object { $_.Name -match 'en-US' } | Select-Object -First 1)
            if (-not $pick.Count) { $pick = @($images | Sort-Object Name | Select-Object -First 1) }
            $src = $pick[0]
            $target = Get-ExportFilePath -Root $Root -Segments @($HmiName, 'Graphics') -Name $name -Extension $src.Extension.ToLowerInvariant() -Used $Used
            Copy-Item -LiteralPath $src.FullName -Destination $target -Force
            [void]$index.Add([pscustomobject][ordered]@{ name = $name; file = (Split-Path -Leaf $target) })
            if ($src.Extension -match '^\.(emf|wmf)$') {
                try {
                    $png = Get-ExportFilePath -Root $Root -Segments @($HmiName, 'Graphics') -Name $name -Extension '.png' -Used $Used
                    Convert-MetafileToPng -Source $src.FullName -Target $png
                    [void]$index.Add([pscustomobject][ordered]@{ name = $name; file = (Split-Path -Leaf $png) })
                } catch { Write-Log "  picture $name kept as $($src.Extension) only (no PNG rendering: $($_.Exception.Message))" 'WARN' }
            }
            $count++
        } catch {
            $msg = $_.Exception.Message
            if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
            [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $HmiName; name = $name; reason = "HMI picture not exported: $msg" })
            Write-Log "  picture $name not exported: $msg" 'WARN'
        } finally {
            if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }
    if ($index.Count) {
        $dir = Join-Path $deviceDir 'Graphics'
        Write-JsonFile -Path (Join-Path $dir 'graphics.json') -Object ([pscustomobject][ordered]@{ graphics = [object[]]$index })
    }
    return $count
}

<#
 Export one WinCC Comfort/Advanced HMI device:
   <HMI>/Screens/<folder>/<screen>.xml   <HMI>/Templates/<folder>/<template>.xml   <HMI>/HMI tags/<folder>/<table>.xml
   <HMI>/Connections/<name>.xml   <HMI>/Text lists/<name>.xml   <HMI>/Graphic lists/<name>.xml   <HMI>/device.xml
   <HMI>/Graphics/<picture>.<ext> + graphics.json  (0.8, with -Project: the pictures the device uses)
 Objects whose export throws, and sections this Openness version does not offer, are recorded in $Skipped.
#>
function Export-HmiTarget {
    param($Hmi, [string]$Root, [hashtable]$Used, [System.Collections.ArrayList]$Skipped, $Project = $null)
    $opts = (Get-TiaType 'Siemens.Engineering.ExportOptions')::WithDefaults
    $target = $Hmi.Target
    $hmiName = $Hmi.Name
    $counts = @{ screens = 0; templates = 0; tagTables = 0; connections = 0; textLists = 0; graphicLists = 0; graphics = 0 }

    $exportOne = {
        param($obj, [string[]]$segments, [string]$kind)
        $path = Get-ExportFilePath -Root $Root -Segments $segments -Name $obj.Name -Extension '.xml' -Used $Used
        try {
            [void]$obj.Export((New-Object System.IO.FileInfo($path)), $opts)
            $counts[$kind]++
        } catch {
            $msg = $_.Exception.Message
            if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
            [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $hmiName; name = $obj.Name; reason = "HMI export error: $msg" })
            Write-Log "Skipped $hmiName/$($obj.Name): $msg" 'WARN'
        }
    }
    # Each section on its own: one the API does not offer (or that throws) is recorded; the others are still exported.
    $section = {
        param([string]$label, [scriptblock]$body)
        try { & $body } catch {
            [void]$Skipped.Add([pscustomobject][ordered]@{ plc = $hmiName; name = $label; reason = "HMI $label not exportable: $($_.Exception.Message)" })
            Write-Log "HMI $hmiName ${label} not exported: $($_.Exception.Message)" 'WARN'
        }
    }

    & $section 'screens' {
        Invoke-GroupWalk $target.ScreenFolder 'Screens' @() { param($o, $g) & $exportOne $o (@($hmiName, 'Screens') + @($g)) 'screens' } 'Folders'
    }
    & $section 'screen templates' {
        Invoke-GroupWalk $target.ScreenTemplateFolder 'ScreenTemplates' @() { param($o, $g) & $exportOne $o (@($hmiName, 'Templates') + @($g)) 'templates' } 'Folders'
    }
    & $section 'HMI tag tables' {
        Invoke-GroupWalk $target.TagFolder 'TagTables' @() { param($o, $g) & $exportOne $o (@($hmiName, 'HMI tags') + @($g)) 'tagTables' } 'Folders'
    }
    & $section 'connections' { foreach ($o in $target.Connections) { & $exportOne $o @($hmiName, 'Connections') 'connections' } }
    & $section 'text lists' { foreach ($o in $target.TextLists) { & $exportOne $o @($hmiName, 'Text lists') 'textLists' } }
    & $section 'graphic lists' { foreach ($o in $target.GraphicLists) { & $exportOne $o @($hmiName, 'Graphic lists') 'graphicLists' } }
    # After screens and lists: the pictures they link (project graphics collection, shared by all devices).
    & $section 'pictures' { if ($Project) { $counts.graphics = Export-HmiGraphics -Project $Project -HmiName $hmiName -Root $Root -Used $Used -Skipped $Skipped } }

    try {
        $info = Get-HmiDeviceInfo $Hmi
        $dir = Join-Path $Root (ConvertTo-SafeFileName $hmiName)
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Write-HmiDeviceFile -Path (Join-Path $dir 'device.xml') -Info $info
        if ($info.TypeName -or $info.OrderNumber) { Write-Log "  $($info.TypeName) $($info.OrderNumber)" }
    } catch { Write-Log "HMI $hmiName device data not written: $($_.Exception.Message)" 'WARN' }

    Write-Log ('  {0} screens, {1} templates, {2} HMI tag tables, {3} connections, {4} text lists, {5} graphic lists, {6} pictures' -f `
            $counts.screens, $counts.templates, $counts.tagTables, $counts.connections, $counts.textLists, $counts.graphicLists, $counts.graphics)
    return [pscustomobject][ordered]@{ name = $hmiName; screens = $counts.screens; tagTables = $counts.tagTables; graphics = $counts.graphics }
}

<# Top-level folders of an export folder that hold an HMI device (Screens, Templates, HMI tags or Connections inside). #>
function Get-HmiFolderNames {
    param([string]$Folder)
    $names = @()
    foreach ($d in Get-ChildItem -LiteralPath $Folder -Directory) {
        foreach ($s in 'Screens', 'Templates', 'HMI tags', 'Connections') {
            if (Test-Path -LiteralPath (Join-Path $d.FullName $s)) { $names += $d.Name; break }
        }
    }
    return , $names
}

<# Export everything from an open project into $ExportDir and write manifest.json. Returns the manifest. #>
function Export-TiaProject {
    param($Ctx, [string]$ExportDir, [string]$TiaVersionName)
    $used = @{}
    $skipped = New-Object System.Collections.ArrayList
    $plcs = New-Object System.Collections.ArrayList
    $project = $Ctx.Project

    foreach ($plc in (Get-PlcSoftwareList $project)) {
        Write-Log "Exporting PLC $($plc.Name)"
        $summary = Export-PlcSoftware -Plc $plc -Root $ExportDir -Used $used -Skipped $skipped
        # Software units (S7-1500): their blocks and types go under "<PLC>/Software units/<unit>/...".
        try {
            if ($plc.PSObject.Properties['SoftwareUnitGroup'] -and $plc.SoftwareUnitGroup) {
                foreach ($unit in $plc.SoftwareUnitGroup.SoftwareUnits) {
                    $u = Export-PlcSoftware -Plc $unit -Root $ExportDir -Used $used -Skipped $skipped -PlcName $plc.Name -Prefix @('Software units', $unit.Name)
                    $summary.blocks += $u.blocks; $summary.types += $u.types; $summary.tagTables += $u.tagTables
                }
            }
        } catch { Write-Log "Software units not exported: $($_.Exception.Message)" 'WARN' }
        Write-Log ("  {0} blocks, {1} data types, {2} tag tables" -f $summary.blocks, $summary.types, $summary.tagTables)
        [void]$plcs.Add($summary)
    }

    # HMI devices (v0.7): WinCC Comfort/Advanced exported, WinCC Unified listed as skipped.
    $hmis = New-Object System.Collections.ArrayList
    if ($NoHmi) { Write-Log 'HMI devices not exported (-NoHmi).' }
    else {
        $hmiList = @()
        try { $hmiList = Get-HmiTargetList $project } catch { Write-Log "HMI devices could not be listed: $($_.Exception.Message)" 'WARN' }
        foreach ($hmi in $hmiList) {
            if ($hmi.Unified) {
                [void]$skipped.Add([pscustomobject][ordered]@{ plc = $hmi.Name; name = $hmi.Name; reason = 'WinCC Unified HMI: not supported yet' })
                continue
            }
            Write-Log "Exporting HMI $($hmi.Name)"
            [void]$hmis.Add((Export-HmiTarget -Hmi $hmi -Root $ExportDir -Used $used -Skipped $skipped -Project $project))
        }
    }

    $hardware = $false
    try {
        $cax = Get-TiaService $project 'Siemens.Engineering.Cax.CaxProvider'
        if ($cax) {
            $hwDir = Join-Path $ExportDir 'Hardware'
            New-Item -ItemType Directory -Path $hwDir -Force | Out-Null
            $aml = Join-Path $hwDir ((ConvertTo-SafeFileName $project.Name) + '.aml')
            $camLog = Join-Path (Split-Path -Parent $ExportDir) 'cax-export.log'
            $hardware = [bool]$cax.Export($project, (New-Object System.IO.FileInfo($aml)), (New-Object System.IO.FileInfo($camLog)))
            if (-not $hardware) { Write-Log "Hardware (CAx) export reported a problem; see $camLog" 'WARN' }
            $hardware = $hardware -and (Test-Path -LiteralPath $aml)
        }
    } catch { Write-Log "Hardware (CAx) export failed: $($_.Exception.Message)" 'WARN' }

    $manifest = New-Manifest -TiaVersionName $TiaVersionName -Project $project.Name -Plcs $plcs -Hardware $hardware -Skipped $skipped -Hmis $hmis
    Write-JsonFile (Join-Path $ExportDir 'manifest.json') $manifest
    return $manifest
}

# ============================================================================================ manifest

function New-Manifest {
    param([string]$TiaVersionName, [string]$Project, $Plcs, [bool]$Hardware, $Skipped, $Hmis = @())
    # "hmis" (v0.7) is an extra field next to the ExportManifest contract; the API stores the manifest as is.
    $m = [ordered]@{
        tool        = 'technician-tia-export'
        toolVersion = $script:ToolVersion
        tiaVersion  = $TiaVersionName
        project     = $Project
        exportedAt  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        exportedBy  = $env:USERNAME
        plcs        = [object[]]@($Plcs)
        hmis        = [object[]]@($Hmis | Where-Object { $_ })
        hardware    = $Hardware
        skipped     = [object[]]@($Skipped)
    }
    return [pscustomobject]$m
}

<# Describe an existing export folder: one PLC per top-level folder with "Program blocks", "PLC tags" or "PLC data types". #>
function Get-FolderManifest {
    param([string]$Folder, [string]$ProjectName)
    $existing = Join-Path $Folder 'manifest.json'
    if (Test-Path -LiteralPath $existing) {
        try {
            $m = [System.IO.File]::ReadAllText($existing, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            if ($m.tool -eq 'technician-tia-export') {
                Write-Log 'Using manifest.json from the export folder'
                if ($NoHmi -and $m.PSObject.Properties['hmis']) { $m.hmis = [object[]]@() }
                return $m
            }
        } catch { Write-Log "Ignoring unreadable manifest.json: $($_.Exception.Message)" 'WARN' }
    }
    $count = { param($dir) if (Test-Path -LiteralPath $dir) { @(Get-ChildItem -LiteralPath $dir -Recurse -File -Filter '*.xml').Count } else { 0 } }
    $plcs = New-Object System.Collections.ArrayList
    foreach ($d in Get-ChildItem -LiteralPath $Folder -Directory) {
        $pb = Join-Path $d.FullName 'Program blocks'; $dt = Join-Path $d.FullName 'PLC data types'; $tg = Join-Path $d.FullName 'PLC tags'
        if ((Test-Path -LiteralPath $pb) -or (Test-Path -LiteralPath $dt) -or (Test-Path -LiteralPath $tg)) {
            [void]$plcs.Add([pscustomobject][ordered]@{ name = $d.Name; blocks = (& $count $pb); types = (& $count $dt); tagTables = (& $count $tg) })
        }
    }
    $hmis = New-Object System.Collections.ArrayList
    if (-not $NoHmi) {
        foreach ($name in (Get-HmiFolderNames $Folder)) {
            $d = Join-Path $Folder $name
            [void]$hmis.Add([pscustomobject][ordered]@{ name = $name; screens = (& $count (Join-Path $d 'Screens')); tagTables = (& $count (Join-Path $d 'HMI tags')) })
        }
    }
    $hardware = @(Get-ChildItem -LiteralPath $Folder -Recurse -File -Filter '*.aml').Count -gt 0
    $tia = 'unknown'
    # TIA version from the PLC files first (HMI files may carry another version, device.xml none), then any XML.
    $xmls = @()
    foreach ($p in $plcs) { $xmls += @(Get-ChildItem -LiteralPath (Join-Path $Folder $p.name) -Recurse -File -Filter '*.xml' | Select-Object -First 5) }
    $xmls += @(Get-ChildItem -LiteralPath $Folder -Recurse -File -Filter '*.xml' | Select-Object -First 20)
    foreach ($x in $xmls) {
        $head = [System.IO.File]::ReadAllText($x.FullName)
        if ($head.Length -gt 4000) { $head = $head.Substring(0, 4000) }
        $mt = [regex]::Match($head, '<Engineering\s+version="([^"]+)"')
        if ($mt.Success) { $tia = $mt.Groups[1].Value; break }
    }
    return New-Manifest -TiaVersionName $tia -Project $ProjectName -Plcs $plcs -Hardware $hardware -Skipped @() -Hmis $hmis
}

# ============================================================================================ packaging

<# Zip the export folder (forward-slash entry names) plus manifest.json at the root. #>
function New-ExportZip {
    param([string]$Folder, [string]$ZipPath, [string]$ManifestJson, [string[]]$ExcludeTop = @())
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
    # DirectoryInfo builds FullName from the root it was given, so the prefix always matches (8.3 names, etc.).
    $dirInfo = New-Object System.IO.DirectoryInfo((Resolve-Path -LiteralPath $Folder).ProviderPath)
    $root = $dirInfo.FullName.TrimEnd('\') + '\'
    $stream = [System.IO.File]::Open($ZipPath, [System.IO.FileMode]::CreateNew)
    $zip = New-Object System.IO.Compression.ZipArchive($stream, [System.IO.Compression.ZipArchiveMode]::Create)
    $n = 0
    try {
        foreach ($f in $dirInfo.EnumerateFiles('*', [System.IO.SearchOption]::AllDirectories)) {
            $rel = $f.FullName.Substring($root.Length).Replace('\', '/')
            if ($rel -eq 'manifest.json' -or $rel -eq 'export.log') { continue }
            if ($ExcludeTop.Count -and ($ExcludeTop -contains ($rel.Split('/')[0]))) { continue }
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)
            $n++
        }
        $entry = $zip.CreateEntry('manifest.json')
        $w = New-Object System.IO.StreamWriter($entry.Open(), $script:Utf8NoBom)
        try { $w.Write($ManifestJson) } finally { $w.Dispose() }
    } finally {
        $zip.Dispose()
        $stream.Dispose()
    }
    Write-Log "Packaged $n files + manifest.json into $ZipPath"
}

# ============================================================================================ upload

<#
 POST the zip as multipart/form-data with the upload token. Returns an exit code:
 0 stored or duplicate ("no change"), 2 other failure, 3 token refused.
#>
function Send-ExportZip {
    param([string]$ZipPath, [string]$Url, [string]$Machine, [string]$BearerToken, [string]$VersionLabel, [string]$ManifestJson, [bool]$Confirm)
    Add-Type -AssemblyName System.Net.Http
    try {
        $proto = [System.Net.SecurityProtocolType]::Tls12
        try { $proto = $proto -bor [System.Net.SecurityProtocolType]'Tls13' } catch { }
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor $proto
    } catch { [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12 }

    $endpoint = '{0}/api/machines/{1}/versions' -f $Url.TrimEnd('/'), [Uri]::EscapeDataString($Machine)
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromMinutes(10)
    $client.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', $BearerToken)
    $form = New-Object System.Net.Http.MultipartFormDataContent
    $fileStream = [System.IO.File]::OpenRead($ZipPath)
    try {
        $addField = {
            param([string]$name, [string]$value)
            $c = New-Object System.Net.Http.StringContent($value, [System.Text.Encoding]::UTF8)
            $cd = New-Object System.Net.Http.Headers.ContentDispositionHeaderValue('form-data')
            $cd.Name = '"' + $name + '"'
            $c.Headers.ContentDisposition = $cd
            $form.Add($c)
        }
        $fileContent = New-Object System.Net.Http.StreamContent($fileStream)
        $fileContent.Headers.ContentType = New-Object System.Net.Http.Headers.MediaTypeHeaderValue('application/zip')
        $cd = New-Object System.Net.Http.Headers.ContentDispositionHeaderValue('form-data')
        $cd.Name = '"file"'
        $cd.FileName = '"' + ([regex]::Replace([System.IO.Path]::GetFileName($ZipPath), '[^A-Za-z0-9._-]', '_')) + '"'
        $fileContent.Headers.ContentDisposition = $cd
        $form.Add($fileContent)
        & $addField 'label' $VersionLabel
        & $addField 'source' 'tia-export-helper'
        & $addField 'manifest' $ManifestJson
        if ($Confirm) { & $addField 'confirmOnline' '1' }

        Write-Log "Uploading to $endpoint"
        try {
            $resp = $client.PostAsync($endpoint, $form).GetAwaiter().GetResult()
        } catch {
            $msg = $_.Exception.Message
            if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
            Write-Log "Upload failed: $msg" 'ERROR'
            return 2
        }
        $status = [int]$resp.StatusCode
        $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $json = $null
        try { $json = $body | ConvertFrom-Json } catch { $json = $null }
        $message = ''
        if ($json -and $json.PSObject.Properties['message']) { $message = [string]$json.message }

        if ($status -ge 200 -and $status -lt 300) {
            $seq = ''
            if ($json -and $json.PSObject.Properties['seq']) { $seq = " as version $($json.seq)" }
            Write-Log "Uploaded$seq (HTTP $status)."
            return 0
        }
        if ($status -eq 409) {
            $existing = $null
            foreach ($p in 'seq', 'versionSeq', 'versionId', 'existingVersionId') {
                if ($json -and $json.PSObject.Properties[$p]) { $existing = $json.$p; break }
            }
            if (-not $existing) {
                $mv = [regex]::Match($message, 'version\s+(\S+)')
                if ($mv.Success) { $existing = $mv.Groups[1].Value.TrimEnd('.') }
            }
            if (-not $existing) { $existing = '(unknown)' }
            Write-Log "No change since version ${existing}: this export is already stored in Technician."
            return 0
        }
        if ($status -eq 401 -or $status -eq 403) {
            Write-Log "Upload token refused (HTTP $status). Check that the token is correct, not revoked and belongs to this machine. $message" 'ERROR'
            return 3
        }
        Write-Log "Upload failed (HTTP $status). $message" 'ERROR'
        return 2
    } finally {
        $form.Dispose()
        $fileStream.Dispose()
        $client.Dispose()
    }
}

# ============================================================================================ one export run

function Get-UploadToken {
    if ($Token) { return $Token }
    return $env:TECHNICIAN_UPLOAD_TOKEN
}

<#
 Run one export: $Kind = 'folder' | 'zip' | 'tia' | 'attach'. Returns an exit code.
 'folder' and 'zip' (an export already on disk) do not need TIA Portal.
#>
function Invoke-ExportRun {
    param([string]$Kind, [string]$Source, [string]$RunDir, [bool]$Confirm)
    $exportDir = Join-Path $RunDir 'export'
    $ctx = $null
    $manifest = $null
    $packFrom = $null
    try {
        switch ($Kind) {
            'folder' {
                $packFrom = (Resolve-Path -LiteralPath $Source).ProviderPath
                $manifest = Get-FolderManifest -Folder $packFrom -ProjectName (Split-Path -Leaf $packFrom)
            }
            'zip' {
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                if (Test-Path -LiteralPath $exportDir) { Remove-Item -LiteralPath $exportDir -Recurse -Force }
                [System.IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Source).ProviderPath, $exportDir)
                $packFrom = $exportDir
                $manifest = Get-FolderManifest -Folder $packFrom -ProjectName ([System.IO.Path]::GetFileNameWithoutExtension($Source))
            }
            default {
                $preferred = $TiaVersion
                if (-not $preferred -and $Source -match '\.z?ap(\d+)$') { $preferred = 'V' + $Matches[1] }
                $openness = Find-TiaOpenness -Preferred $preferred
                if (-not $openness) { throw 'TIA Portal Openness was not found (registry HKLM:\SOFTWARE\Siemens\Automation\Openness). Install TIA Portal V18-V20 with Openness.' }
                if ($Kind -eq 'tia' -and $Source -match '\.ap(\d+)$' -and $openness.Version -ne "V$($Matches[1])") {
                    throw "This project needs TIA Portal V$($Matches[1]); found $($openness.Version). Archive it (.zap) or install the matching version: the helper never upgrades a project in place."
                }
                Import-TiaOpenness $openness
                if (Test-Path -LiteralPath $exportDir) { Remove-Item -LiteralPath $exportDir -Recurse -Force }
                New-Item -ItemType Directory -Path $exportDir | Out-Null
                $ctx = Open-TiaSource -Path $Source -AttachToRunning:($Kind -eq 'attach')
                $manifest = Export-TiaProject -Ctx $ctx -ExportDir $exportDir -TiaVersionName $openness.Version
                $packFrom = $exportDir
            }
        }
    } catch {
        Write-Log "Export failed: $($_.Exception.Message)" 'ERROR'
        return 1
    } finally {
        if ($ctx) { Close-TiaSource $ctx }
    }

    foreach ($s in @($manifest.skipped)) { if ($s) { Write-Log "Not exported: $($s.plc)/$($s.name) ($($s.reason))" 'WARN' } }
    $manifestJson = $manifest | ConvertTo-Json -Depth 6
    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $zipPath = Join-Path $RunDir ((ConvertTo-SafeFileName $manifest.project) + '-' + $stamp + '.zip')
    $exclude = @()
    if ($NoHmi) { $exclude = @(Get-HmiFolderNames $packFrom); if ($exclude.Count) { Write-Log ('Left out HMI folders (-NoHmi): ' + ($exclude -join ', ')) } }
    try { New-ExportZip -Folder $packFrom -ZipPath $zipPath -ManifestJson $manifestJson -ExcludeTop $exclude }
    catch { Write-Log "Packaging failed: $($_.Exception.Message)" 'ERROR'; return 1 }

    if ($NoUpload) { Write-Log "No upload (-NoUpload). Zip: $zipPath"; return 0 }

    $versionLabel = $Label
    if (-not $versionLabel) { $versionLabel = '{0} {1}' -f $manifest.project, (Get-Date).ToString('yyyy-MM-dd HH:mm') }
    return Send-ExportZip -ZipPath $zipPath -Url $ApiUrl -Machine $MachineId -BearerToken (Get-UploadToken) -VersionLabel $versionLabel -ManifestJson $manifestJson -Confirm $Confirm
}

# ============================================================================================ watch mode

function Get-WatchKey {
    param($Item)
    if ($Item.PSIsContainer) {
        $files = @(Get-ChildItem -LiteralPath $Item.FullName -Recurse -File)
        $size = ($files | Measure-Object -Property Length -Sum).Sum
        $mtime = ($files | ForEach-Object { $_.LastWriteTimeUtc.Ticks } | Measure-Object -Maximum).Maximum
        if (-not $size) { $size = 0 }; if (-not $mtime) { $mtime = 0 }
        $modified = New-Object DateTime([long]$mtime, ([DateTimeKind]::Utc))
        return @{ Key = '{0}|{1}|{2}' -f $Item.FullName.ToLowerInvariant(), $size, $mtime; Modified = $modified }
    }
    return @{ Key = '{0}|{1}|{2}' -f $Item.FullName.ToLowerInvariant(), $Item.Length, $Item.LastWriteTimeUtc.Ticks; Modified = $Item.LastWriteTimeUtc }
}

function Read-WatchState {
    param([string]$Path)
    $state = @{}
    if (Test-Path -LiteralPath $Path) {
        try {
            $obj = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            foreach ($p in $obj.PSObject.Properties) { $state[$p.Name] = $p.Value }
        } catch { Write-Log "Watch state $Path unreadable; starting fresh: $($_.Exception.Message)" 'WARN' }
    }
    return $state
}

function Write-WatchState {
    param([string]$Path, [hashtable]$State)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $obj = New-Object psobject
    foreach ($k in $State.Keys) { $obj | Add-Member -NotePropertyName $k -NotePropertyValue $State[$k] }
    Write-JsonFile $Path $obj
}

<#
 Poll $Folder for items matching $Pattern. Project archives (.zapNN / .apNN) are exported with TIA Portal;
 an export folder or a .zip of an export is packaged directly (no TIA Portal needed).
 Each item is processed once per (path, size, last write time); failures are retried up to 3 times.
#>
function Start-WatchLoop {
    param([string]$Folder, [string]$OutRoot, [string]$StatePath, [bool]$Once)
    $Folder = (Resolve-Path -LiteralPath $Folder).ProviderPath
    Write-Log "Watching $Folder for '$Pattern' every $IntervalSeconds s (state: $StatePath)"
    while ($true) {
        $state = Read-WatchState $StatePath
        $processed = 0
        foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Filter $Pattern)) {
            $k = Get-WatchKey $item
            $entry = $null
            if ($state.ContainsKey($k.Key)) { $entry = $state[$k.Key] }
            if ($entry -and ($entry.status -eq 'done' -or [int]$entry.attempts -ge 3)) { continue }
            if (((Get-Date).ToUniversalTime() - $k.Modified).TotalSeconds -lt $SettleSeconds) { continue }

            $kind = 'tia'
            if ($item.PSIsContainer) { $kind = 'folder' } elseif ($item.Extension -eq '.zip') { $kind = 'zip' }
            $runDir = Join-Path $OutRoot ((ConvertTo-SafeFileName $item.BaseName -MaxLength 40) + '-' + (Get-Date).ToString('yyyyMMdd-HHmmss'))
            New-Item -ItemType Directory -Path $runDir -Force | Out-Null
            Write-Log "Processing $($item.FullName)"
            $code = Invoke-ExportRun -Kind $kind -Source $item.FullName -RunDir $runDir -Confirm $false
            $attempts = 1
            if ($entry) { $attempts = [int]$entry.attempts + 1 }
            $status = 'failed'
            if ($code -eq 0) { $status = 'done' }
            $state[$k.Key] = [pscustomobject][ordered]@{ status = $status; attempts = $attempts; exitCode = $code; at = (Get-Date).ToUniversalTime().ToString('o') }
            Write-WatchState $StatePath $state
            $processed++
        }
        Write-Log "Watch poll done: processed $processed item(s)."
        if ($Once) { return 0 }
        Start-Sleep -Seconds $IntervalSeconds
    }
}

# ============================================================================================ self-test

function Invoke-SelfTest {
    $ok = $true
    $report = {
        param([bool]$pass, [string]$text)
        if ($pass) { Write-Log "[PASS] $text" } else { Write-Log "[FAIL] $text" 'WARN' }
    }
    & $report ([Environment]::Is64BitProcess) '64-bit PowerShell'
    if (-not [Environment]::Is64BitProcess) { $ok = $false }

    $preferred = $TiaVersion
    if (-not $preferred -and $ProjectPath -match '\.z?ap(\d+)$') { $preferred = 'V' + $Matches[1] }
    $openness = Find-TiaOpenness -Preferred $preferred
    if ($openness) { & $report $true "TIA Portal Openness $($openness.Version) found: $($openness.Dll)" }
    else { & $report $false 'TIA Portal Openness not found in HKLM:\SOFTWARE\Siemens\Automation\Openness'; $ok = $false }

    $inGroup = Test-OpennessGroup
    & $report $inGroup "User $env:USERNAME is in the 'Siemens TIA Openness' group (sign out and in after adding)"
    if (-not $inGroup) {
        $ok = $false
        Write-Log ('       ' + (Get-OpennessGroupAdvice))
    }

    if ($ApiUrl) {
        try {
            $h = Invoke-RestMethod -Uri ($ApiUrl.TrimEnd('/') + '/api/health') -TimeoutSec 15
            & $report ([bool]$h.ok) "Technician answers at $ApiUrl"
        } catch { & $report $false "Technician not reachable at $ApiUrl ($($_.Exception.Message))"; $ok = $false }
    }
    if (-not (Get-UploadToken)) { Write-Log '[INFO] No upload token given (-Token or TECHNICIAN_UPLOAD_TOKEN); needed for uploads.' }

    if ($openness -and ($ProjectPath -or $Attach) -and [Environment]::Is64BitProcess) {
        $ctx = $null
        try {
            Import-TiaOpenness $openness
            $ctx = Open-TiaSource -Path $ProjectPath -AttachToRunning:$Attach
            & $report $true "Project '$($ctx.Name)' opened"
            $plcs = Get-PlcSoftwareList $ctx.Project
            & $report ($plcs.Count -gt 0) "$($plcs.Count) PLC(s) found"
            foreach ($plc in $plcs) {
                $c = @{ blocks = 0; protected = 0 }
                Invoke-GroupWalk $plc.BlockGroup 'Blocks' @() {
                    param($b, $g)
                    $c.blocks++
                    try { if ($b.IsKnowHowProtected) { $c.protected++ } } catch { }
                }
                Write-Log "       $($plc.Name): $($c.blocks) blocks ($($c.protected) know-how protected)"
            }
            if ($plcs.Count -eq 0) { $ok = $false }
            if (-not $NoHmi) {
                try {
                    $hmiList = Get-HmiTargetList $ctx.Project
                    Write-Log "[INFO] $($hmiList.Count) HMI device(s) found"
                    foreach ($h in $hmiList) {
                        if ($h.Unified) { Write-Log "       $($h.Name): WinCC Unified (not exported yet)"; continue }
                        $c = @{ screens = 0; templates = 0; tagTables = 0 }
                        try { Invoke-GroupWalk $h.Target.ScreenFolder 'Screens' @() { param($s, $g) $c.screens++ } 'Folders' } catch { }
                        try { Invoke-GroupWalk $h.Target.ScreenTemplateFolder 'ScreenTemplates' @() { param($s, $g) $c.templates++ } 'Folders' } catch { }
                        try { Invoke-GroupWalk $h.Target.TagFolder 'TagTables' @() { param($s, $g) $c.tagTables++ } 'Folders' } catch { }
                        Write-Log "       $($h.Name): $($c.screens) screens, $($c.templates) templates, $($c.tagTables) HMI tag tables"
                    }
                } catch { Write-Log "[WARN] HMI devices could not be listed: $($_.Exception.Message)" 'WARN' }
            }
        } catch {
            & $report $false "Opening the project failed: $($_.Exception.Message)"
            $ok = $false
        } finally { if ($ctx) { Close-TiaSource $ctx } }
    } elseif (-not ($ProjectPath -or $Attach)) {
        Write-Log '[INFO] Give -ProjectPath or -Attach to also test opening the project.'
    }
    if ($ok) { Write-Log 'Self-test passed.'; return 0 }
    Write-Log 'Self-test failed.' 'ERROR'
    return 1
}

# ============================================================================================ main

function Invoke-Main {
    $sources = @(@($ProjectPath, $FromFolder, $WatchFolder) | Where-Object { $_ }).Count
    if ($Attach -and -not $ProjectPath) { $sources++ }
    if (-not $SelfTest -and $sources -ne 1) {
        Write-Log 'Give exactly one source: -ProjectPath, -Attach, -FromFolder or -WatchFolder (see Get-Help .\Export-ToTechnician.ps1).' 'ERROR'
        return 1
    }
    if ($SelfTest) { return Invoke-SelfTest }

    if (-not $NoUpload) {
        $missing = @()
        if (-not $ApiUrl) { $missing += '-ApiUrl' }
        if (-not $MachineId) { $missing += '-MachineId' }
        if (-not (Get-UploadToken)) { $missing += '-Token (or TECHNICIAN_UPLOAD_TOKEN)' }
        if ($missing) { Write-Log ('Missing for upload: ' + ($missing -join ', ') + '. Use -NoUpload to only export.') 'ERROR'; return 1 }
    }

    $confirm = $false
    if ($ConfirmOnline) {
        if ($WatchFolder) { Write-Log '-ConfirmOnline is not used with -WatchFolder (an archive is not the CPU).' 'WARN' }
        elseif ($NoUpload) { Write-Log '-ConfirmOnline has no effect with -NoUpload.' 'WARN' }
        elseif ($Force) { $confirm = $true }
        else {
            Write-Host ''
            Write-Host '-ConfirmOnline tells Technician: "I compared the project and the CPU in TIA Portal (online/offline'
            Write-Host 'compare) and they are equal." Technician then takes the CPU checksum it reads as belonging to this'
            Write-Host 'version. Only answer yes if you did that comparison just now.'
            $answer = Read-Host 'Project and CPU compared equal? (yes/no)'
            $confirm = $answer -match '^(y|yes|j|ja)$'
            if (-not $confirm) { Write-Log 'Not confirmed: uploading without confirmOnline.' 'WARN' }
        }
    }

    if ($WatchFolder) {
        $statePath = $StateFile
        if (-not $statePath) {
            $statePath = Join-Path (Join-Path $env:LOCALAPPDATA 'Technician\tia-export') ('watch-' + (Get-ShortHash ((Resolve-Path -LiteralPath $WatchFolder).ProviderPath.ToLowerInvariant())) + '.json')
        }
        return Start-WatchLoop -Folder $WatchFolder -OutRoot $script:Out -StatePath $statePath -Once $WatchOnce.IsPresent
    }

    $kind = 'tia'
    $src = $ProjectPath
    if ($FromFolder) {
        $src = $FromFolder
        if ((Test-Path -LiteralPath $FromFolder -PathType Leaf) -and $FromFolder -match '\.zip$') { $kind = 'zip' } else { $kind = 'folder' }
    } elseif ($Attach) { $kind = 'attach' }
    if ($src -and -not (Test-Path -LiteralPath $src)) { Write-Log "Not found: $src" 'ERROR'; return 1 }
    return Invoke-ExportRun -Kind $kind -Source $src -RunDir $script:Out -Confirm $confirm
}

$exitCode = 1
try {
    $script:Out = Initialize-OutDir $OutDir
    Write-Log "Technician TIA export helper $($script:ToolVersion), log: $($script:LogPath)"
    $exitCode = Invoke-Main
} catch {
    Write-Log "Unexpected error: $($_.Exception.Message)" 'ERROR'
    $exitCode = 1
}
exit ([int](@($exitCode)[-1]))
