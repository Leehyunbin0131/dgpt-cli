// `dgpt update`: replaces an installation made by install.sh or install.ps1 with the latest GitHub release.
import { styleText } from "node:util";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { formatVersionCheckError, isNewerPackageVersion, isOfflineModeEnabled } from "./pi-internals.ts";
import { getInstallerCommand, getInstallerManagedDir, getLatestReleaseVersion, installRelease } from "./release.ts";

/** Update dgpt. `force` reinstalls the latest release. A failure is reported and sets the exit code. */
export async function updateDgpt(force: boolean): Promise<void> {
	if (isOfflineModeEnabled()) {
		console.log(styleText("yellow", "Skipped dgpt update (offline mode)"));
		return;
	}
	const installDir = getInstallerManagedDir();
	if (!installDir) {
		console.error(
			styleText("red", "dgpt cannot update this installation: the dgpt installer did not create it.", {
				stream: process.stderr,
			}),
		);
		console.error(`Update it the way it was installed, or install the latest release with: ${getInstallerCommand()}`);
		process.exitCode = 1;
		return;
	}
	try {
		const version = await getLatestReleaseVersion();
		if (!force && !isNewerPackageVersion(version, VERSION)) {
			console.log(styleText("green", `dgpt is already up to date (v${VERSION})`));
			return;
		}
		await installRelease(installDir, version, (message) => console.log(styleText("dim", message)));
		console.log(styleText("green", `Updated dgpt from ${VERSION} to ${version}`));
	} catch (error) {
		console.error(
			styleText("red", `Error: Could not update dgpt: ${formatVersionCheckError(error)}`, {
				stream: process.stderr,
			}),
		);
		process.exitCode = 1;
	}
}
