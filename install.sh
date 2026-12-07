#!/bin/sh
# dgpt installer for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.sh | sh
#
# Environment overrides:
#   DGPT_REPO              GitHub repository (default: Leehyunbin0131/dgpt-cli)
#   DGPT_VERSION           Release to install: "latest" (default), "0.1.0" or "v0.1.0"
#   DGPT_INSTALL_DIR       Where the release is unpacked (default: $HOME/.local/share/dgpt)
#   DGPT_BIN_DIR           Where the dgpt launcher is written (default: $HOME/.local/bin)
#   DGPT_RELEASE_BASE_URL  Download base URL holding the archive and SHA256SUMS
#   DGPT_GITHUB_BASE_URL   GitHub host used to build the download URL (default: https://github.com)
#   DGPT_NO_MODIFY_PATH    Set to 1 to leave shell profiles untouched
#   DGPT_ALLOW_MUSL        Set to 1 to install on musl Linux that has a glibc compatibility layer
#   DGPT_MUSL_LOADER_GLOB  Space-separated globs for the musl loader (default: /lib and /usr/lib)

set -eu

# Written into every install directory. Only a directory that holds both the
# dgpt binary and this marker is ever replaced.
MARKER=".dgpt-installer-managed"

# Paths created by this invocation; cleanup touches nothing else.
TMP_DIR=""
STAGE_DIR=""
BACKUP_PARENT=""
WRAPPER_TMP=""
INSTALL_DIR=""
# 1 while the new release is in place but the install is not finished.
SWAPPED=0
# Holds the previous launcher as "dgpt" until the install is finished.
LAUNCHER_BAK_DIR=""
LAUNCHER_TARGET=""
# The new launcher, while the install is not finished.
LAUNCHER_NEW=""
PROBE=""
# The per-destination lock, set only once this invocation holds it.
LOCK_DIR=""

say() {
	printf '%s\n' "$*"
}

warn() {
	printf 'dgpt-install: %s\n' "$*" >&2
}

die() {
	printf 'dgpt-install: error: %s\n' "$*" >&2
	exit 1
}

have() {
	command -v "$1" >/dev/null 2>&1
}

cleanup() {
	status=$?
	trap - EXIT
	[ -n "$PROBE" ] && rm -f "$PROBE"
	# An unfinished install takes its launcher with it, and the previous
	# launcher goes back to where it was.
	if [ -n "$LAUNCHER_NEW" ]; then
		rm -f "$LAUNCHER_NEW" || true
	fi
	if [ -n "$LAUNCHER_BAK_DIR" ]; then
		if [ -e "$LAUNCHER_BAK_DIR/dgpt" ] || [ -L "$LAUNCHER_BAK_DIR/dgpt" ]; then
			if [ ! -e "$LAUNCHER_TARGET" ] && [ ! -L "$LAUNCHER_TARGET" ] &&
				mv "$LAUNCHER_BAK_DIR/dgpt" "$LAUNCHER_TARGET" 2>/dev/null; then
				rm -rf "$LAUNCHER_BAK_DIR" || true
			else
				warn "could not restore the previous launcher; it is kept at $LAUNCHER_BAK_DIR/dgpt"
			fi
		else
			rm -rf "$LAUNCHER_BAK_DIR" || true
		fi
	fi
	# An unfinished install is taken out again, so the previous one can go back.
	if [ "$SWAPPED" = 1 ]; then
		rm -rf "$INSTALL_DIR" || true
	fi
	if [ -n "$BACKUP_PARENT" ]; then
		if [ -d "$BACKUP_PARENT/prev" ] || [ -L "$BACKUP_PARENT/prev" ]; then
			if [ ! -e "$INSTALL_DIR" ] && [ ! -L "$INSTALL_DIR" ] &&
				mv "$BACKUP_PARENT/prev" "$INSTALL_DIR" 2>/dev/null; then
				rm -rf "$BACKUP_PARENT" || true
			else
				warn "could not restore the previous install; it is kept at $BACKUP_PARENT/prev"
			fi
		else
			rm -rf "$BACKUP_PARENT" || true
		fi
	fi
	[ -n "$STAGE_DIR" ] && rm -rf "$STAGE_DIR"
	[ -n "$WRAPPER_TMP" ] && rm -f "$WRAPPER_TMP"
	[ -n "$TMP_DIR" ] && rm -rf "$TMP_DIR"
	# Last: the destination stays locked until it is back in a settled state.
	if [ -n "$LOCK_DIR" ]; then
		rmdir "$LOCK_DIR" 2>/dev/null || warn "could not remove the install lock $LOCK_DIR"
	fi
	exit "$status"
}

# Quote a string for use inside single quotes in POSIX shell.
shell_quote() {
	printf '%s' "$1" | sed "s/'/'\\\\''/g"
}

# Quote a string for use inside single quotes in fish.
fish_quote() {
	printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g"
}

absolute_dir() {
	dir=$1
	case "$dir" in
		/*) ;;
		*) dir="$(pwd)/$dir" ;;
	esac
	# Strip trailing slashes, keeping a lone "/".
	while [ "$dir" != "/" ] && [ "${dir%/}" != "$dir" ]; do
		dir=${dir%/}
	done
	printf '%s' "$dir"
}

# Print the physical path of an absolute directory: symlinks, "." and ".." are
# resolved for every component that exists, and the components that do not
# exist yet are appended as written.
physical_dir() {
	rest=${1#/}
	phys=/
	missing=""
	while [ -n "$rest" ]; do
		comp=${rest%%/*}
		case "$rest" in
			*/*) rest=${rest#*/} ;;
			*) rest="" ;;
		esac
		case "$comp" in
			"" | .)
				continue
				;;
			..)
				if [ -z "$missing" ]; then
					phys=$(cd -P "$phys/.." && pwd -P) || return 1
				else
					case "$missing" in
						*/*) missing=${missing%/*} ;;
						*) missing="" ;;
					esac
				fi
				continue
				;;
		esac
		if [ -n "$missing" ]; then
			missing="$missing/$comp"
		elif [ -d "${phys%/}/$comp" ]; then
			phys=$(cd -P "${phys%/}/$comp" && pwd -P) || return 1
		else
			missing=$comp
		fi
	done
	if [ -n "$missing" ]; then
		printf '%s/%s' "${phys%/}" "$missing"
	else
		printf '%s' "$phys"
	fi
}

# Fail unless the install directory is absent, empty, or an earlier install.
check_install_dir() {
	if [ -e "$INSTALL_DIR" ] || [ -L "$INSTALL_DIR" ]; then
		[ -d "$INSTALL_DIR" ] || die "$INSTALL_DIR exists and is not a directory"
		# A listing that fails prints nothing, which must not pass for "empty".
		entries=$(ls -A "$INSTALL_DIR" 2>/dev/null) ||
			die "could not list $INSTALL_DIR; refusing to replace a directory that cannot be inspected. Choose another DGPT_INSTALL_DIR or fix its permissions."
		[ -n "$entries" ] || return 0
		if [ ! -f "$INSTALL_DIR/dgpt" ] || [ ! -f "$INSTALL_DIR/$MARKER" ]; then
			die "$INSTALL_DIR is not empty and was not created by the dgpt installer; refusing to replace it. Choose another DGPT_INSTALL_DIR or remove it yourself."
		fi
	fi
}

# Fail unless the launcher can be written into the bin directory.
check_bin_dir() {
	bin_dir=$1
	if [ -e "$bin_dir" ] || [ -L "$bin_dir" ]; then
		[ -d "$bin_dir" ] || die "DGPT_BIN_DIR $bin_dir exists and is not a directory"
		if [ ! -w "$bin_dir" ] || [ ! -x "$bin_dir" ]; then
			die "DGPT_BIN_DIR $bin_dir is not writable"
		fi
		if [ -d "$bin_dir/dgpt" ] && [ ! -L "$bin_dir/dgpt" ]; then
			die "$bin_dir/dgpt is a directory; cannot write the dgpt launcher"
		fi
		return 0
	fi
	ancestor=$bin_dir
	while [ ! -e "$ancestor" ] && [ ! -L "$ancestor" ]; do
		ancestor=$(dirname "$ancestor")
	done
	[ -d "$ancestor" ] || die "cannot create DGPT_BIN_DIR $bin_dir: $ancestor is not a directory"
	if [ ! -w "$ancestor" ] || [ ! -x "$ancestor" ]; then
		die "cannot create DGPT_BIN_DIR $bin_dir: $ancestor is not writable"
	fi
}

# Take the per-destination lock, or stop before anything is changed. mkdir is
# atomic, so only one installer at a time gets past this for one destination.
acquire_lock() {
	lock="$1/.dgpt-install-$(basename "$INSTALL_DIR").lock"
	if mkdir "$lock" 2>/dev/null; then
		LOCK_DIR=$lock
		return 0
	fi
	if [ -d "$lock" ]; then
		die "another dgpt installation into $INSTALL_DIR is in progress; nothing was changed. If no other installer is running, remove $lock and run the installer again."
	fi
	die "could not create the install lock $lock; nothing was changed"
}

# Succeeds when the install directory and the bin directory, which both exist
# by now, are two directories. Comparing their names is not enough: on a
# case-insensitive filesystem "Tools" and "tools" are one directory.
distinct_directories() {
	if [ "$INSTALL_DIR" -ef "$1" ] 2>/dev/null; then
		return 1
	fi
	# -ef is not POSIX. A file made in one directory shows up in the other
	# exactly when they are the same directory.
	PROBE=$(mktemp "$INSTALL_DIR/.dgpt-probe.XXXXXX") || {
		PROBE=""
		return 1
	}
	shared=0
	if [ -e "$1/$(basename "$PROBE")" ]; then
		shared=1
	fi
	rm -f "$PROBE" || return 1
	PROBE=""
	[ "$shared" = 0 ]
}

# The release binaries are linked against glibc and cannot run on musl.
is_musl_linux() {
	if have ldd; then
		# musl's ldd prints its banner on stderr and exits non-zero.
		case "$(ldd --version 2>&1 || true)" in
			*[Mm][Uu][Ss][Ll]*) return 0 ;;
			*GNU* | *GLIBC* | *[Gg]libc*) return 1 ;;
		esac
	fi
	if have getconf; then
		case "$(getconf GNU_LIBC_VERSION 2>/dev/null || true)" in
			glibc*) return 1 ;;
		esac
	fi
	# glibc is not confirmed, so a musl loader means musl. An ld-linux loader
	# next to it proves nothing: Alpine's gcompat installs one.
	# shellcheck disable=SC2086 # the globs are meant to be split and expanded
	for loader in ${DGPT_MUSL_LOADER_GLOB:-/lib/ld-musl-*.so* /usr/lib/ld-musl-*.so*}; do
		if [ -e "$loader" ]; then
			return 0
		fi
	done
	return 1
}

detect_platform() {
	os=$(uname -s)
	arch=$(uname -m)

	case "$os" in
		Darwin) os=darwin ;;
		Linux) os=linux ;;
		MINGW* | MSYS* | CYGWIN*)
			die "this installer does not support Windows shells; run install.ps1 from PowerShell instead"
			;;
		*) die "unsupported operating system: $os" ;;
	esac

	case "$arch" in
		x86_64 | amd64) arch=x64 ;;
		arm64 | aarch64) arch=arm64 ;;
		*) die "unsupported CPU architecture: $arch" ;;
	esac

	# An x86_64 shell on Apple Silicon runs under Rosetta; install the native build.
	if [ "$os" = darwin ] && [ "$arch" = x64 ]; then
		if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
			arch=arm64
		fi
	fi

	printf '%s-%s' "$os" "$arch"
}

download() {
	url=$1
	dest=$2
	if have curl; then
		curl -fsSL --retry 2 -o "$dest" "$url"
	elif have wget; then
		wget -qO "$dest" "$url"
	else
		die "curl or wget is required to download dgpt"
	fi
}

sha256_of() {
	if have sha256sum; then
		sha256sum "$1" | awk '{ print $1 }'
	elif have shasum; then
		shasum -a 256 "$1" | awk '{ print $1 }'
	else
		die "sha256sum or shasum is required to verify the download; refusing to install unverified files"
	fi
}

# Print the checksum recorded for exactly this file name, or nothing.
expected_sha256() {
	awk -v name="$2" '
		{
			file = $2
			sub(/^\*/, "", file)
			if (NF == 2 && file == name) {
				print tolower($1)
				exit
			}
		}
	' "$1"
}

verify_checksum() {
	archive=$1
	sums=$2
	name=$3

	expected=$(expected_sha256 "$sums" "$name")
	[ -n "$expected" ] || die "SHA256SUMS has no entry for $name; refusing to install"
	case "$expected" in
		*[!0-9a-f]*) die "SHA256SUMS entry for $name is not a SHA-256 hash; refusing to install" ;;
	esac
	[ "${#expected}" -eq 64 ] || die "SHA256SUMS entry for $name is not a SHA-256 hash; refusing to install"

	actual=$(sha256_of "$archive" | tr 'A-F' 'a-f')
	[ -n "$actual" ] || die "could not compute the SHA-256 of $name; refusing to install"
	if [ "$actual" != "$expected" ]; then
		die "checksum mismatch for $name (expected $expected, got $actual); refusing to install"
	fi
}

# Swap the unpacked release into place. The previous install stays in
# BACKUP_PARENT until commit_install, so cleanup can put it back.
install_release() {
	source_dir=$1

	parent=$(dirname "$INSTALL_DIR")
	mkdir -p "$parent"
	# From here to the end of the run no other installer touches this
	# destination, so the directory checked below is the one that is replaced.
	acquire_lock "$parent"
	check_install_dir

	# Stage next to the target so the final rename stays on one filesystem.
	STAGE_DIR=$(mktemp -d "$parent/.dgpt-stage.XXXXXX") ||
		die "could not create a staging directory in $parent"
	mv "$source_dir" "$STAGE_DIR/dgpt"
	chmod +x "$STAGE_DIR/dgpt/dgpt"
	: >"$STAGE_DIR/dgpt/$MARKER"

	if [ -d "$INSTALL_DIR" ]; then
		BACKUP_PARENT=$(mktemp -d "$parent/.dgpt-bak.XXXXXX") ||
			die "could not create a backup directory in $parent"
		mv "$INSTALL_DIR" "$BACKUP_PARENT/prev" ||
			die "could not move the previous install aside; it was left in place"
	fi

	mv "$STAGE_DIR/dgpt" "$INSTALL_DIR" ||
		die "could not move the new release into $INSTALL_DIR; the previous install was kept"
	SWAPPED=1

	stage=$STAGE_DIR
	STAGE_DIR=""
	rm -rf "$stage" || warn "could not remove $stage"
}

# The install is complete: drop the previous launcher and release.
commit_install() {
	SWAPPED=0
	LAUNCHER_NEW=""
	if [ -n "$LAUNCHER_BAK_DIR" ]; then
		old=$LAUNCHER_BAK_DIR
		LAUNCHER_BAK_DIR=""
		rm -rf "$old" || warn "could not remove the previous launcher at $old"
	fi
	if [ -n "$BACKUP_PARENT" ]; then
		old=$BACKUP_PARENT
		BACKUP_PARENT=""
		rm -rf "$old" || warn "could not remove the previous install at $old"
	fi
}

# Returns non-zero, without exiting, when the launcher cannot be written.
write_wrapper() {
	bin_dir=$1
	target="$bin_dir/dgpt"

	mkdir -p "$bin_dir" || return 1
	if [ -d "$target" ] && [ ! -L "$target" ]; then
		warn "$target is a directory; cannot write the dgpt launcher"
		return 1
	fi

	# Write to an exclusively created temporary file and rename, so an existing
	# symlink is replaced instead of being written through.
	WRAPPER_TMP=$(mktemp "$bin_dir/.dgpt-wrapper.XXXXXX") || {
		WRAPPER_TMP=""
		return 1
	}
	{
		printf '%s\n' '#!/bin/sh'
		printf '%s\n' '# Generated by the dgpt installer.'
		printf "exec '%s/dgpt' \"\$@\"\n" "$(shell_quote "$INSTALL_DIR")"
	} >"$WRAPPER_TMP" || return 1
	chmod 755 "$WRAPPER_TMP" || return 1
	# mv would move the file into a directory that a symlink points at, so an
	# existing launcher is moved out of the way first. It is kept, not removed:
	# cleanup puts it back if the install does not finish.
	if [ -e "$target" ] || [ -L "$target" ]; then
		LAUNCHER_BAK_DIR=$(mktemp -d "$bin_dir/.dgpt-launcher-bak.XXXXXX") || {
			LAUNCHER_BAK_DIR=""
			return 1
		}
		LAUNCHER_TARGET=$target
		mv "$target" "$LAUNCHER_BAK_DIR/dgpt" || return 1
	fi
	mv -f "$WRAPPER_TMP" "$target" || return 1
	WRAPPER_TMP=""
	LAUNCHER_NEW=$target
}

# Stop an install whose release is already swapped in. The EXIT trap removes
# the new release and restores the previous one.
fail_install() {
	if [ -n "$BACKUP_PARENT" ]; then
		die "$1; the previous install was kept"
	fi
	die "$1; nothing was installed"
}

# Sets PROFILE_FILE and PROFILE_LINE for the user's login shell.
select_profile() {
	bin_dir=$1
	shell_name=$(basename "${SHELL:-sh}")

	case "$shell_name" in
		zsh)
			PROFILE_FILE="${ZDOTDIR:-$HOME}/.zshrc"
			;;
		bash)
			PROFILE_FILE="$HOME/.bashrc"
			# macOS terminals start login shells, which skip ~/.bashrc and read
			# only the first of these that exists.
			if [ "$(uname -s)" = Darwin ]; then
				PROFILE_FILE="$HOME/.bash_profile"
				for candidate in .bash_profile .bash_login .profile; do
					if [ -f "$HOME/$candidate" ]; then
						PROFILE_FILE="$HOME/$candidate"
						break
					fi
				done
			fi
			;;
		fish)
			PROFILE_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish"
			;;
		*)
			PROFILE_FILE="$HOME/.profile"
			;;
	esac

	if [ "$shell_name" = fish ]; then
		PROFILE_LINE="set -gx PATH '$(fish_quote "$bin_dir")' \$PATH # dgpt"
	else
		PROFILE_LINE="export PATH='$(shell_quote "$bin_dir")':\"\$PATH\" # dgpt"
	fi
}

configure_path() {
	bin_dir=$1

	case ":${PATH:-}:" in
		*":$bin_dir:"*)
			return 0
			;;
	esac

	select_profile "$bin_dir"

	if [ "${DGPT_NO_MODIFY_PATH:-0}" = 1 ]; then
		say ""
		say "$bin_dir is not on your PATH. Add it with:"
		say "  $PROFILE_LINE"
		return 0
	fi

	if [ -f "$PROFILE_FILE" ] && grep -Fqx -- "$PROFILE_LINE" "$PROFILE_FILE"; then
		say ""
		say "$PROFILE_FILE already adds $bin_dir to your PATH."
	else
		mkdir -p "$(dirname "$PROFILE_FILE")"
		# Start on a fresh line even if the profile lacks a trailing newline.
		if [ -s "$PROFILE_FILE" ] && [ -n "$(tail -c 1 "$PROFILE_FILE")" ]; then
			printf '\n' >>"$PROFILE_FILE"
		fi
		printf '%s\n' "$PROFILE_LINE" >>"$PROFILE_FILE"
		say ""
		say "Added $bin_dir to your PATH in $PROFILE_FILE."
	fi
	say "Restart your shell, or run this in the current one:"
	say "  $PROFILE_LINE"
}

main() {
	[ -n "${HOME:-}" ] || die "HOME is not set"

	repo=${DGPT_REPO:-Leehyunbin0131/dgpt-cli}
	version=${DGPT_VERSION:-latest}
	github_base=${DGPT_GITHUB_BASE_URL:-https://github.com}
	github_base=${github_base%/}
	INSTALL_DIR=$(absolute_dir "${DGPT_INSTALL_DIR:-$HOME/.local/share/dgpt}")
	bin_dir=$(absolute_dir "${DGPT_BIN_DIR:-$HOME/.local/bin}")

	[ "$INSTALL_DIR" != "/" ] || die "DGPT_INSTALL_DIR must not be /"
	# Compare physical paths: "dir/." or a symlink to the install directory
	# would otherwise replace the binary with a launcher that runs itself.
	physical_install=$(physical_dir "$INSTALL_DIR") || die "could not resolve DGPT_INSTALL_DIR $INSTALL_DIR"
	physical_bin=$(physical_dir "$bin_dir") || die "could not resolve DGPT_BIN_DIR $bin_dir"
	[ "$physical_install" != "/" ] || die "DGPT_INSTALL_DIR must not be /"
	[ "$physical_install" != "$physical_bin" ] ||
		die "DGPT_INSTALL_DIR and DGPT_BIN_DIR must be different directories"
	# Two names can still be one directory, for example on a case-insensitive
	# filesystem. Checked again once both directories exist.
	if [ -d "$INSTALL_DIR" ] && [ -d "$bin_dir" ] && [ "$INSTALL_DIR" -ef "$bin_dir" ] 2>/dev/null; then
		die "DGPT_INSTALL_DIR and DGPT_BIN_DIR must be different directories"
	fi

	# Everything that can be checked is checked before anything is downloaded
	# or an existing install is touched.
	check_install_dir
	check_bin_dir "$bin_dir"

	if [ "$version" = latest ]; then
		tag=latest
		base_url="$github_base/$repo/releases/latest/download"
	else
		tag="v${version#v}"
		base_url="$github_base/$repo/releases/download/$tag"
	fi
	if [ -n "${DGPT_RELEASE_BASE_URL:-}" ]; then
		base_url=${DGPT_RELEASE_BASE_URL%/}
	fi

	platform=$(detect_platform)
	archive_name="dgpt-$platform.tar.gz"

	case "$platform" in
		linux-*)
			if [ "${DGPT_ALLOW_MUSL:-0}" != 1 ] && is_musl_linux; then
				die "this system uses musl libc (for example Alpine Linux), but the dgpt release binaries need glibc. Build dgpt from source instead: $github_base/$repo. If a glibc compatibility layer is installed, set DGPT_ALLOW_MUSL=1 to install anyway."
			fi
			;;
	esac

	have tar || die "tar is required to unpack dgpt"

	TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/dgpt-install.XXXXXX")
	trap cleanup EXIT
	trap 'exit 130' INT
	trap 'exit 143' TERM HUP

	say "Installing dgpt ($tag, $platform)"
	say "Downloading $base_url/$archive_name"
	download "$base_url/$archive_name" "$TMP_DIR/$archive_name" ||
		die "could not download $base_url/$archive_name"
	download "$base_url/SHA256SUMS" "$TMP_DIR/SHA256SUMS" ||
		die "could not download $base_url/SHA256SUMS"

	verify_checksum "$TMP_DIR/$archive_name" "$TMP_DIR/SHA256SUMS" "$archive_name"
	say "Checksum verified."

	mkdir "$TMP_DIR/extract"
	tar -xzf "$TMP_DIR/$archive_name" -C "$TMP_DIR/extract" ||
		die "could not unpack $archive_name"
	if [ ! -f "$TMP_DIR/extract/dgpt/dgpt" ] || [ -L "$TMP_DIR/extract/dgpt/dgpt" ]; then
		die "$archive_name does not contain the dgpt binary"
	fi

	install_release "$TMP_DIR/extract/dgpt"
	# On failure the EXIT trap removes the new release and restores the old one.
	mkdir -p "$bin_dir" || fail_install "could not create DGPT_BIN_DIR $bin_dir"
	# Both directories exist now. If they are one directory, the launcher would
	# overwrite the binary it is supposed to start.
	distinct_directories "$bin_dir" ||
		fail_install "DGPT_INSTALL_DIR and DGPT_BIN_DIR must be different directories"
	write_wrapper "$bin_dir" || fail_install "could not write the dgpt launcher to $bin_dir/dgpt"
	commit_install

	say "Installed dgpt to $INSTALL_DIR"
	say "Launcher written to $bin_dir/dgpt"

	configure_path "$bin_dir"

	say ""
	say "Next steps:"
	say "  dgpt auth login dgpt"
	say "  dgpt"
}

main "$@"
