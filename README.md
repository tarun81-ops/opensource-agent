# Contributions

A desktop code editor for open source contributions. Add GitHub projects, press "Check for new issues", and it sorts their open issues into "ready to fix" and "needs discussion", easiest first. Projects that ban AI are flagged.

For an issue that is ready, it can write the fix: Claude Code reads the code and changes a private copy, the project's own tests run in Docker, and a second model checks the change. You see it only if all of that passed. Then you keep or reject each part. If you reject some, the tests and the check run again on what is left. In a repo with several projects, the app finds the one the issue is about and tests that. If installing it fails, Claude gets the error and corrects the commands, twice at most.

## Needs

- Node 22 or newer, and git
- [Claude Code](https://claude.com/claude-code), signed in. It rates the issues with your own login. Without it, issues are sorted but not rated.
- [Docker](https://www.docker.com/products/docker-desktop/), running. Only needed to write fixes.
- Optional: the GitHub CLI (`gh`), signed in, so GitHub allows more requests per hour.

## Start

    npm install
    npm start

Projects are downloaded to `Contributions` in your home folder. Edits save by themselves. F6 moves between the parts of the window.

## Your account

The first time, you choose a name and a password, and get a recovery code. Keep the code somewhere safe: if you forget the password, it is the only way back in. The account exists only on this computer.

- Your project list, issues and settings are encrypted (AES-256-GCM). The password and the code unlock the key and are never stored.
- The app locks after 10 minutes without use and when the computer sleeps. You can change both in Settings, or lock it with Ctrl + L.
- A fix that is being written goes on while the app is locked. For that, the key stays in memory until you close the app.
- Project folders, and the private copies that fixes are written in, are normal folders. The password does not protect them from someone who can use your computer account. Your computer's own password and drive encryption, such as BitLocker, do that.

## Watching a fix

Open an issue while its fix is being written to follow it live: the four stages and their time, each file Claude reads or changes, what the installation and the tests print, and the tokens used so far. The record stays with the issue under "How it went". The API price shows what the work would cost through the API; with your own Claude login, your plan covers it.

## The workspace

It works like the editors you know.

- **Explorer:** make, rename and delete files and folders with the buttons on top, a right click, or F2 and Delete. Deleted files go to the Recycle Bin or Trash. `M` marks a changed file and `U` one that is not in Git yet.
- **Layout:** drag the edges of the side bar and the terminal to resize them, and double click an edge to undo that. The buttons at the top right hide them, move them to the right, or leave only the code. The app remembers the layout.
- **Commands:** Ctrl + Shift + P finds every action by name.

| Keys | What they do |
| --- | --- |
| Ctrl + P | Open a file |
| Ctrl + Shift + F | Search the project |
| Ctrl + Shift + E | Go to the Explorer |
| Ctrl + B | Show or hide the side bar |
| Ctrl + J | Show or hide the terminal |

If you paste a link to your own fork, the app adds the original project, because that is where the issues are.

## Limits

- It reads GitHub only. It cannot post, push or open a pull request.
- Fixes work for any project whose tests can run in a Linux container. Tried on real projects in Python, JavaScript and TypeScript, Go, Rust, Java, Ruby, PHP, C# and C. C++, Kotlin, Elixir, Dart, Swift, Perl, Haskell and Julia are allowed but not tried yet.
- Tests that need PostgreSQL, MySQL, MariaDB, Redis or MongoDB get their own empty database for each run. Other services do not work.
- Android, iPhone, Mac, Windows-only and Unity projects cannot be tested here. The app says so and writes no fix. When a project's setup fails, the reason is kept, so the next issue does not spend tokens on it again.
- It works on one fix per project at a time.
- The Claude steps have been tested with a stand-in, not yet with a real login.
- Tested on Linux. Mac and Windows have not been tried.

## Tests

    npm test
    npm run test:app
    npm run test:explorer
    npm run test:paste
    npm run test:fix

The others open the real window and need the internet. The last one also needs Docker, and writes a fix from start to finish. `npm run test:sandbox` checks that project code really is contained.
