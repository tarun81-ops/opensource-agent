# Contributions

A desktop code editor for open source contributions. Add GitHub repos, press Start, and it sorts their open issues into "ready to fix" and "needs discussion", easiest first. Projects that ban AI are flagged.

For an issue that is ready, it can write the fix: Claude Code reads the code and changes a private copy, the project's own tests run in Docker, and a second model checks the change. You see it only if all of that passed.

## Needs

- Node 22 or newer, and git
- [Claude Code](https://claude.com/claude-code), signed in. It rates the issues with your own login. Without it, issues are sorted but not rated.
- [Docker](https://www.docker.com/products/docker-desktop/), running. Only needed to write fixes.
- Optional: the GitHub CLI (`gh`), signed in, so GitHub allows more requests per hour.

## Start

    npm install
    npm start

Projects are downloaded to `Contributions` in your home folder. Edits save by themselves. F6 moves between the parts of the window.

## Limits

- It reads GitHub only. It cannot post, push or open a pull request.
- Fixes are for Python and JavaScript or TypeScript projects whose tests need no database or other service.
- It works on one fix per project at a time.
- The Claude steps have been tested with a stand-in, not yet with a real login.
- Tested on Linux. Mac and Windows have not been tried.

## Tests

    npm test
    npm run test:app

The second one opens the real window and needs the internet. With Docker running it also writes a fix from start to finish. `npm run test:sandbox` checks that project code really is contained.
