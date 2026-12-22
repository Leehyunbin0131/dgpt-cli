# Runs dgpt with Node from the npm packages in package-lock.json.
{
  autoPatchelfHook,
  fd,
  importNpmLock,
  lib,
  libxcb,
  makeWrapper,
  nodejs_22,
  ripgrep,
  stdenv,
  wl-clipboard,
  xclip,
}:

let
  nodejs = nodejs_22;
  inherit (stdenv.hostPlatform) isLinux;

  packageJson = lib.importJSON ../package.json;
  packageLock = lib.importJSON ../package-lock.json;
  withoutDev = manifest: removeAttrs manifest [ "devDependencies" ];

  # What dgpt calls: its search and clipboard tools.
  tools = [
    fd
    ripgrep
  ]
  ++ lib.optionals isLinux [
    wl-clipboard
    xclip
  ];
in
stdenv.mkDerivation {
  pname = "dgpt";
  inherit (packageJson) version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../CHANGELOG.md
      ../LICENSE
      ../LICENSE-MIT
      ../README.md
      ../docs
      ../package.json
      ../src
    ];
  };

  # Only what dgpt runs with: the development tools of the lock file are large.
  npmDeps = importNpmLock {
    package = withoutDev packageJson;
    packageLock = packageLock // {
      packages = lib.mapAttrs (_path: withoutDev) (
        lib.filterAttrs (_path: entry: !(entry.dev or false)) packageLock.packages
      );
    };
  };
  npmRebuildFlags = [ "--ignore-scripts" ];

  nativeBuildInputs = [
    nodejs
    importNpmLock.npmConfigHook
    makeWrapper
  ]
  ++ lib.optionals isLinux [ autoPatchelfHook ];

  buildInputs = [
    nodejs
  ]
  ++ lib.optionals isLinux [
    stdenv.cc.cc.lib
    libxcb
  ];

  dontBuild = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall

    # npm's hidden lock references every build-time tarball in the Nix store.
    rm -f node_modules/.package-lock.json
    mkdir -p "$out/lib/dgpt" "$out/share/licenses/dgpt"
    cp -R CHANGELOG.md README.md docs node_modules package.json src "$out/lib/dgpt/"
    cp LICENSE LICENSE-MIT "$out/share/licenses/dgpt/"

    # Node goes last, for npm installs only: the bash tool keeps the user's node and npm.
    makeWrapper ${lib.getExe nodejs} "$out/bin/dgpt" \
      --add-flags "$out/lib/dgpt/src/cli.ts" \
      --prefix PATH : ${lib.makeBinPath tools} \
      --suffix PATH : ${lib.makeBinPath [ nodejs ]}

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck

    export HOME="$TMPDIR"
    test "$("$out/bin/dgpt" --version 2>&1)" = "${packageJson.version}"
    DGPT_API_KEY=offline "$out/bin/dgpt" --offline --list-models > "$TMPDIR/models"
    grep -Eq '^dgpt[[:space:]]+gpt-' "$TMPDIR/models"
    grep -Eq '^dgpt[[:space:]]+claude-' "$TMPDIR/models"

    # A native helper that cannot be loaded would only switch off the clipboard, so load each one here.
    platform="$(node -p 'process.platform + "-" + process.arch')"
    for helper in "$out"/lib/dgpt/node_modules/@earendil-works/pi-tui/native/*/prebuilds/"$platform"/*.node; do
      node -e 'require(process.argv[1])' "$helper"
    done
    node -e 'require(process.argv[1])' "$out/lib/dgpt/node_modules/@silvia-odwyer/photon-node"

    runHook postInstallCheck
  '';

  meta = {
    description = "D:GPT CLI for Daegu University's API gateway";
    homepage = "https://github.com/Leehyunbin0131/dgpt-cli";
    license = with lib.licenses; [
      mit
      blueOak100
    ];
    mainProgram = "dgpt";
    platforms = [
      "aarch64-darwin"
      "aarch64-linux"
      "x86_64-darwin"
      "x86_64-linux"
    ];
    sourceProvenance = with lib.sourceTypes; [
      fromSource
      binaryNativeCode
    ];
  };
}
