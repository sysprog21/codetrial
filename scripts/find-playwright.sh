# Sourced, so no shebang: the dialect is stated for shellcheck instead.
# shellcheck shell=sh

# Sets PLAYWRIGHT_PATH from the devDependencies of the repo at $1, so the usual
# path is `npm install` with no environment variable. PLAYWRIGHT_PATH stays an
# override for a Playwright installed elsewhere.
find_playwright()
{
    if [ -z "${PLAYWRIGHT_PATH:-}" ]; then
        PLAYWRIGHT_PATH=$(node -e "console.log(require.resolve('playwright', { paths: [process.argv[1]] }))" "$1" 2> /dev/null || true)
    fi
    if [ -z "$PLAYWRIGHT_PATH" ]; then
        echo "Playwright is not installed. From the repo root:" >&2
        echo "  npm install && npx playwright install chromium" >&2
        echo "Or set PLAYWRIGHT_PATH to an existing Playwright module." >&2
        return 1
    fi
}
