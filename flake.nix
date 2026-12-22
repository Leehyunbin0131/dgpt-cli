{
  description = "D:GPT CLI for Daegu University's API gateway";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    # nixpkgs unstable no longer supports Intel macOS. Keep using the final
    # Darwin branch that does so for the x86_64-darwin package.
    nixpkgs-darwin-x64.url = "github:NixOS/nixpkgs/nixpkgs-26.05-darwin";
  };

  outputs =
    {
      self,
      nixpkgs,
      nixpkgs-darwin-x64,
    }:
    let
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-darwin"
        "x86_64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
      nixpkgsFor = system: if system == "x86_64-darwin" then nixpkgs-darwin-x64 else nixpkgs;
      packageFor =
        system:
        let
          pkgs = import (nixpkgsFor system) { inherit system; };
        in
        pkgs.callPackage ./nix/package.nix { source = self; };
    in
    {
      packages = forAllSystems (system: {
        default = self.packages.${system}.dgpt;
        dgpt = packageFor system;
      });

      apps = forAllSystems (system: {
        default = self.apps.${system}.dgpt;
        dgpt = {
          type = "app";
          program = nixpkgs.lib.getExe self.packages.${system}.dgpt;
          meta.description = self.packages.${system}.dgpt.meta.description;
        };
      });

      checks = forAllSystems (system: {
        inherit (self.packages.${system}) dgpt;
      });

      overlays.default = final: _previous: {
        dgpt = final.callPackage ./nix/package.nix { source = self; };
      };
    };
}
