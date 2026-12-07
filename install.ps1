# dgpt installer for Windows (Windows PowerShell 5.1 and PowerShell 7+).
#
#   irm https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.ps1 | iex
#
# Parameters, or the matching environment variables:
#   -Repo          DGPT_REPO              GitHub repository (default: Leehyunbin0131/dgpt-cli)
#   -Version       DGPT_VERSION           "latest" (default), "0.1.0" or "v0.1.0"
#   -InstallDir    DGPT_INSTALL_DIR       Install directory (default: %LOCALAPPDATA%\dgpt)
#   -BaseUrl       DGPT_RELEASE_BASE_URL  Download base URL holding the archive and SHA256SUMS
#   -NoModifyPath  DGPT_NO_MODIFY_PATH=1  Leave the user PATH untouched

param(
	[string]$Repo,
	[string]$Version,
	[string]$InstallDir,
	[string]$BaseUrl,
	[switch]$NoModifyPath
)

function Get-DgptSetting {
	param([string]$Value, [string]$EnvName, [string]$Default)

	if (-not [string]::IsNullOrWhiteSpace($Value)) {
		return $Value
	}
	$fromEnv = [Environment]::GetEnvironmentVariable($EnvName)
	if (-not [string]::IsNullOrWhiteSpace($fromEnv)) {
		return $fromEnv
	}
	return $Default
}

function Get-DgptArch {
	$name = $null
	try {
		$name = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
	} catch {
		$name = $null
	}
	if ([string]::IsNullOrWhiteSpace($name)) {
		# PROCESSOR_ARCHITEW6432 holds the real architecture for a 32-bit process.
		$name = $env:PROCESSOR_ARCHITEW6432
	}
	if ([string]::IsNullOrWhiteSpace($name)) {
		$name = $env:PROCESSOR_ARCHITECTURE
	}
	if ([string]::IsNullOrWhiteSpace($name)) {
		throw 'Could not detect the CPU architecture of this machine.'
	}

	switch ($name.ToUpperInvariant()) {
		'ARM64' { return 'arm64' }
		'X64' { return 'x64' }
		'AMD64' { return 'x64' }
		default { throw "Unsupported CPU architecture: $name. dgpt supports Windows x64 and arm64." }
	}
}

function Get-DgptNormalizedPath {
	param([string]$Path)

	if ([string]::IsNullOrWhiteSpace($Path)) {
		return ''
	}
	return $Path.Trim().Trim('"').TrimEnd('\', '/').ToLowerInvariant()
}

# $ExpandVariables is for a raw REG_EXPAND_SZ value only. Windows expands %VAR%
# in such a value; in a REG_SZ value, and in the process PATH, it is literal text.
function Test-DgptPathContains {
	param([string]$PathValue, [string]$Directory, [bool]$ExpandVariables = $false)

	$wanted = Get-DgptNormalizedPath $Directory
	if ([string]::IsNullOrEmpty($PathValue)) {
		return $false
	}
	foreach ($entry in $PathValue.Split(';')) {
		if ((Get-DgptNormalizedPath $entry) -eq $wanted) {
			return $true
		}
		if ($ExpandVariables) {
			$expanded = [Environment]::ExpandEnvironmentVariables($entry)
			if ((Get-DgptNormalizedPath $expanded) -eq $wanted) {
				return $true
			}
		}
	}
	return $false
}

function Get-DgptExpectedHash {
	param([string]$SumsPath, [string]$FileName)

	foreach ($line in [System.IO.File]::ReadAllLines($SumsPath)) {
		$parts = $line.Trim() -split '\s+', 2
		if ($parts.Count -ne 2) {
			continue
		}
		$name = $parts[1].Trim()
		if ($name.StartsWith('*')) {
			$name = $name.Substring(1)
		}
		if ($name -ceq $FileName) {
			return $parts[0]
		}
	}
	return $null
}

# Tell running programs (Explorer, and so new terminals) that the environment
# changed. Best effort: the PATH is already saved when this runs.
function Send-DgptEnvironmentChange {
	try {
		if (-not ('Dgpt.Installer.NativeMethods' -as [type])) {
			$signature = '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
			Add-Type -Namespace 'Dgpt.Installer' -Name 'NativeMethods' -MemberDefinition $signature -ErrorAction Stop
		}
		# HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG, 5 second timeout.
		$result = [UIntPtr]::Zero
		[void][Dgpt.Installer.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
	} catch {
		Write-Verbose "Could not broadcast the environment change: $_"
	}
}

function Add-DgptToPath {
	param([string]$Directory)

	# Read and write the registry value itself. [Environment]::GetEnvironmentVariable
	# expands %VAR% entries and SetEnvironmentVariable writes REG_SZ, which would
	# permanently break entries such as %SDK_HOME%\bin.
	$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
	if ($null -eq $key) {
		$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
	}
	try {
		$userPath = ''
		$kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
		if ($key.GetValueNames() -contains 'Path') {
			$kind = $key.GetValueKind('Path')
			if (($kind -ne [Microsoft.Win32.RegistryValueKind]::ExpandString) -and ($kind -ne [Microsoft.Win32.RegistryValueKind]::String)) {
				throw "The user PATH in HKCU\Environment has the unexpected registry type $kind. Add $Directory to your PATH yourself."
			}
			$userPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
		}

		# A REG_EXPAND_SZ PATH can hold the same directory as %VAR%\dgpt.
		$expand = $kind -eq [Microsoft.Win32.RegistryValueKind]::ExpandString
		if (Test-DgptPathContains $userPath $Directory $expand) {
			Write-Host "$Directory is already on your user PATH."
		} else {
			if ([string]::IsNullOrEmpty($userPath)) {
				$newPath = $Directory
			} else {
				$newPath = $userPath.TrimEnd(';') + ';' + $Directory
			}
			$key.SetValue('Path', $newPath, $kind)
			Send-DgptEnvironmentChange
			$escapedDir = $Directory.Replace("'", "''")
			Write-Host "Added $Directory to your user PATH. New terminals will pick it up."
			Write-Host 'If you ran this via "powershell -c", refresh PATH in your current PowerShell window with:'
			Write-Host "  `$env:PATH = '$escapedDir;' + `$env:PATH"
		}
	} finally {
		$key.Close()
	}

	if (-not (Test-DgptPathContains $env:PATH $Directory)) {
		$env:PATH = $Directory + ';' + $env:PATH
	}
}

function Install-Dgpt {
	# Scoped to this function so "irm | iex" does not change the caller's session.
	$ErrorActionPreference = 'Stop'
	# The progress bar makes Invoke-WebRequest very slow on Windows PowerShell 5.1.
	$ProgressPreference = 'SilentlyContinue'

	if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
		throw 'install.ps1 only supports Windows. On macOS or Linux use install.sh.'
	}

	# Windows PowerShell 5.1 does not negotiate TLS 1.2 by default.
	try {
		[Net.ServicePointManager]::SecurityProtocol =
			[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
	} catch {
		Write-Verbose "Could not enable TLS 1.2: $_"
	}

	$repoName = Get-DgptSetting $Repo 'DGPT_REPO' 'Leehyunbin0131/dgpt-cli'
	$requested = Get-DgptSetting $Version 'DGPT_VERSION' 'latest'
	$localAppData = $env:LOCALAPPDATA
	if ([string]::IsNullOrWhiteSpace($localAppData)) {
		$localAppData = [Environment]::GetFolderPath('LocalApplicationData')
	}
	$target = Get-DgptSetting $InstallDir 'DGPT_INSTALL_DIR' (Join-Path $localAppData 'dgpt')
	$target = [System.IO.Path]::GetFullPath($target).TrimEnd('\', '/')
	$skipPath = $NoModifyPath.IsPresent -or ($env:DGPT_NO_MODIFY_PATH -eq '1')

	if ($requested -eq 'latest') {
		$tag = 'latest'
		$releaseUrl = "https://github.com/$repoName/releases/latest/download"
	} else {
		$tag = 'v' + ($requested -replace '^v', '')
		$releaseUrl = "https://github.com/$repoName/releases/download/$tag"
	}
	$releaseUrl = (Get-DgptSetting $BaseUrl 'DGPT_RELEASE_BASE_URL' $releaseUrl).TrimEnd('/')

	$arch = Get-DgptArch
	$archiveName = "dgpt-windows-$arch.zip"

	$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('dgpt-install-' + [Guid]::NewGuid().ToString('N'))
	$stageDir = $null
	$backupDir = $null

	try {
		New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

		$archivePath = Join-Path $tempDir $archiveName
		$sumsPath = Join-Path $tempDir 'SHA256SUMS'

		Write-Host "Installing dgpt ($tag, windows-$arch)"
		Write-Host "Downloading $releaseUrl/$archiveName"
		try {
			Invoke-WebRequest -UseBasicParsing -Uri "$releaseUrl/$archiveName" -OutFile $archivePath
			Invoke-WebRequest -UseBasicParsing -Uri "$releaseUrl/SHA256SUMS" -OutFile $sumsPath
		} catch {
			throw "Download from $releaseUrl failed: $($_.Exception.Message)"
		}

		$expected = Get-DgptExpectedHash $sumsPath $archiveName
		if ([string]::IsNullOrWhiteSpace($expected)) {
			throw "SHA256SUMS has no entry for $archiveName. Refusing to install."
		}
		if ($expected -notmatch '^[0-9a-fA-F]{64}$') {
			throw "SHA256SUMS entry for $archiveName is not a SHA-256 hash. Refusing to install."
		}
		$actual = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
		if ($actual.ToLowerInvariant() -ne $expected.ToLowerInvariant()) {
			throw "Checksum mismatch for $archiveName (expected $expected, got $actual). Refusing to install."
		}
		Write-Host 'Checksum verified.'

		$extractDir = Join-Path $tempDir 'extract'
		Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force
		if (-not (Test-Path -LiteralPath (Join-Path $extractDir 'dgpt.exe') -PathType Leaf)) {
			throw "$archiveName does not contain dgpt.exe."
		}
		# Marks the directory as created by this installer. Only a directory that
		# holds both dgpt.exe and this marker is ever replaced.
		$markerName = '.dgpt-installer-managed'
		[System.IO.File]::WriteAllText((Join-Path $extractDir $markerName), '')

		if (Test-Path -LiteralPath $target) {
			if (-not (Test-Path -LiteralPath $target -PathType Container)) {
				throw "$target exists and is not a directory."
			}
			# Only ever replace an empty directory or an earlier install.
			$hasBinary = Test-Path -LiteralPath (Join-Path $target 'dgpt.exe') -PathType Leaf
			$hasMarker = Test-Path -LiteralPath (Join-Path $target $markerName) -PathType Leaf
			$hasContent = @(Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1).Count -gt 0
			if ($hasContent -and -not ($hasBinary -and $hasMarker)) {
				throw "$target is not empty and was not created by the dgpt installer. Refusing to replace it. Choose another install directory or remove it yourself."
			}
		}

		$parent = Split-Path -Parent $target
		if (-not [string]::IsNullOrEmpty($parent)) {
			New-Item -ItemType Directory -Path $parent -Force | Out-Null
		}

		# Stage next to the target so the final rename stays on one volume.
		$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 8)
		$stageDir = "$target.new.$suffix"
		Move-Item -LiteralPath $extractDir -Destination $stageDir

		if (Test-Path -LiteralPath $target) {
			$backupDir = "$target.old.$suffix"
			try {
				[System.IO.Directory]::Move($target, $backupDir)
			} catch {
				$backupDir = $null
				throw "Could not replace $target because it is in use. Close every running dgpt and run the installer again. ($($_.Exception.Message))"
			}
		}

		try {
			[System.IO.Directory]::Move($stageDir, $target)
		} catch {
			$reason = $_.Exception.Message
			if ($backupDir -and -not (Test-Path -LiteralPath $target)) {
				[System.IO.Directory]::Move($backupDir, $target)
				$backupDir = $null
			}
			throw "Could not move the new release into $target. The previous install was kept. Close every running dgpt and run the installer again. ($reason)"
		}
		$stageDir = $null

		if ($backupDir) {
			$old = $backupDir
			$backupDir = $null
			try {
				Remove-Item -LiteralPath $old -Recurse -Force
			} catch {
				Write-Warning "Could not remove the previous install at ${old}: $($_.Exception.Message)"
			}
		}

		Write-Host "Installed dgpt to $target"

		if ($skipPath) {
			if (-not (Test-DgptPathContains $env:PATH $target)) {
				Write-Host "$target is not on your PATH. Add it to run dgpt from any terminal."
			}
		} else {
			Add-DgptToPath $target
		}

		Write-Host ''
		Write-Host 'Next steps:'
		Write-Host '  dgpt auth login dgpt'
		Write-Host '  dgpt'
	} finally {
		# An interrupted swap leaves the previous install in the backup directory.
		if ($backupDir -and (Test-Path -LiteralPath $backupDir) -and -not (Test-Path -LiteralPath $target)) {
			try {
				[System.IO.Directory]::Move($backupDir, $target)
			} catch {
				Write-Warning "Could not restore the previous install from ${backupDir}: $($_.Exception.Message)"
			}
		}
		if ($stageDir -and (Test-Path -LiteralPath $stageDir)) {
			Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
		}
		if (Test-Path -LiteralPath $tempDir) {
			Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
		}
	}
}

Install-Dgpt
