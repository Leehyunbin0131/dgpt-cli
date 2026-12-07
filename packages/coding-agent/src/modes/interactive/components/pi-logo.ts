import { backgroundAnsi, foregroundAnsi, isAppleTerminalSession, rgbColor } from "@earendil-works/pi-tui";
import { APP_NAME, APP_TITLE } from "../../../config.ts";
import { theme } from "../theme/theme.ts";

const CORAL = rgbColor(228, 138, 122);
const BLUE = rgbColor(79, 142, 179);
const YELLOW = rgbColor(234, 182, 93);
const EMERALD = rgbColor(46, 184, 134);
const SKY = rgbColor(79, 158, 212);
const RESET = "\x1b[0m";

/**
 * The D:GPT logo ("D:" mark): 5 cells wide and 2 lines tall, drawn with half blocks:
 *
 *   emerald emerald .       .   .
 *   emerald .       emerald .   yellow
 *   sky     .       sky     .   .
 *   sky     sky     .       .   yellow
 */
function dgptLogoLines(): [string, string] {
	const mode = theme.getColorMode();
	const fg = (color: typeof EMERALD) => foregroundAnsi(color, mode);
	const top = `${fg(EMERALD)}█▀▄${RESET} ${fg(YELLOW)}▄${RESET}`;
	const bottom = `${fg(SKY)}█▄▀${RESET} ${fg(YELLOW)}▄${RESET}`;
	return [top, bottom];
}

/**
 * The startup half-block logo: 2 lines tall, fixed brand colors across themes (following the
 * terminal's color mode). Renders the D:GPT mark when branded as `dgpt`, otherwise pi's mark:
 *
 *   coral coral coral .
 *   blue  .     coral .
 *   blue  blue  .     yellow
 *   blue  .     .     yellow
 */
export function piLogoLines(): [string, string] {
	if (APP_NAME === "dgpt") return dgptLogoLines();
	const mode = theme.getColorMode();
	const fg = (color: typeof CORAL) => foregroundAnsi(color, mode);
	// The fourth cell of the top line is empty, so it is padded to the same width as the bottom line.
	const top = `${fg(CORAL)}${backgroundAnsi(BLUE, mode)}▀${RESET}${fg(CORAL)}▀█${RESET} `;
	const bottom = `${fg(BLUE)}█▀${RESET} ${fg(YELLOW)}█${RESET}`;
	return [top, bottom];
}

/**
 * Whether to draw the half-block logo. Apple Terminal draws gaps between rows and misaligns the half blocks,
 * so it gets the text wordmark instead. Unknown rebrands also fall back to their text wordmark.
 */
export function supportsPiLogo(): boolean {
	return (APP_NAME === "pi" || APP_NAME === "dgpt") && !isAppleTerminalSession();
}

/** Text fallback for the logo: styled "D:GPT" / "Pi", or the title of another rebranded distribution. */
export function piWordmark(): string {
	const mode = theme.getColorMode();
	const fg = (color: typeof CORAL) => foregroundAnsi(color, mode);
	if (APP_NAME === "dgpt") return `${fg(EMERALD)}D${fg(YELLOW)}:${fg(SKY)}GPT${RESET}`;
	if (APP_NAME !== "pi") return `${fg(CORAL)}${APP_TITLE}${RESET}`;
	return `${fg(CORAL)}P${RESET}${fg(YELLOW)}i${RESET}`;
}
