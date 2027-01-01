# Contributions

A desktop code editor for open source contributions. Add a GitHub project, and it reads its open issues by itself and sorts them into "ready to fix" and "needs discussion", easiest first. Every issue says whether someone already has a pull request for it, so you can pick one that is free. Issues with a person assigned are left out, and the app says how many. "Check for new issues" looks again. Projects that ban AI are flagged.

For an issue that is ready, it can write the fix: Claude Code reads the code and changes a private copy, the project's own tests run in Docker, and a second model checks the change. Both follow the project's own rules: its contribution guide, its file for coding agents and its pull request template, which the app reads for every project. You see it only if all of that passed. Then you keep or reject each part. If you reject some, the tests and the check run again on what is left. For a hard issue, Claude first goes through the whole project: all of it when it is small, otherwise a map of every file and what it defines, and then every part connected with the issue. If the computer or the app stops in the middle of a fix, the app goes on where it was the next time you open it, once Docker runs. A fix that you paused waits for you. In a repo with several projects, the app finds the one the issue is about and tests that. If the fix turns out to belong to another one, that one is tested instead. If installing it fails, Claude gets the error and corrects the commands, twice at most.

## Needs

- Node 22 or newer, and git
- [Claude Code](https://claude.com/claude-code), signed in. It rates the issues with your own login. Without it, issues are sorted but not rated.
- [Docker](https://www.docker.com/products/docker-desktop/), running. Only needed to write fixes.
- To open pull requests: a GitHub sign-in on this computer. The easiest way is the [GitHub CLI](https://cli.github.com): run `gh auth login` once. It also lets GitHub answer more requests per hour.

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

## Several projects

You can leave a project at any moment and go on in another one. A fix keeps running in the first while you read code, edit or start a fix in the second. Three projects at most get a fix at the same time, and Settings changes that number. Each fix has its own live view and its own Pause button.

In the workspace, choose the project at the top. Each one keeps its open files, your place in the code and its terminal. The Issues page can show one project or all of them.

## Asking Claude

Press "Ask Claude" or Ctrl + I to talk with Claude about a project: how the fix is going, which issue to start with, or what the open file does. Every project has its own conversation, and you can ask in one while a fix or an answer is still coming in another. Claude knows the project's issues, its fixes with their latest steps, and the file and the text you have selected. It can search and read the code, but not change anything or steer a running fix. Conversations are saved encrypted on this computer. Each question uses tokens of your plan, and the Usage page counts them.

## Watching a fix

Open an issue while its fix is being written to follow it live: the four stages and their time, each file Claude reads or changes, what the installation and the tests print, and the tokens used so far. The record stays with the issue under "How it went". The API price shows what the work would cost through the API; with your own Claude login, your plan covers it.

The dial shows the same at a glance: one coloured arc for each stage, and a ring that fills once a minute. What a project needs is installed only once. The app keeps tested setups, so the next issue starts without installing. They may take 10 GB together. Above that, the ones unused for longest are deleted. Settings shows the space they take, changes the limit and deletes them all. Other images in your Docker are never touched, and the base images the app downloads, such as `node` or `postgres`, are not counted.

On Windows, Docker keeps everything in one file. It uses freed space again, but the file may not get smaller right away.

## When a fix does not work out

The issue says why. You can write a hint, such as where the cause is or how the tests are started, and press "Try again". Claude reads it apart from the issue, as your own words, and the app also uses it to find the right code. The hint stays on this computer and goes only to the AI model.

A finished fix can be written again too, with "Redo fix" on its page. The earlier fix stays until a new one is ready, and comes back when the new try finds nothing or is paused. A fix that is already in a pull request stays as it is.

## Changing to another issue

A project gets one fix at a time. Until that fix is sent, other issues of the project show which fix is in the way, and let you open it, set it aside or delete it there. "Set aside" keeps it for later. "Delete fix", also on the fix's own page, asks first, then deletes the fix and puts its issue back in the list. Deleting changes nothing on GitHub and nothing in your own project folder.

## Is it already done?

"Free to fix" lists the issues nobody has a pull request for, and "Already has a pull request" the others. The app compares the texts of the open pull requests and of the issues, in both directions. When you open an issue, it also asks GitHub about that one: pull requests that were merged or closed, and those named in comments. A pull request that neither side names cannot be found this way. For a taken issue you can still write a fix, but the app asks you to read the other one first.

## Which one is most likely to be merged?

"Best chance" on the Issues page, and the list on Home, put the free issues first that maintainers will most likely merge a fix for. Each one says good, fair or low, and its page says why. What counts most is how many recent pull requests from outside its team the project merged, and how fast. Then come what the maintainers said (a label such as "help wanted", an issue they wrote, a reply), how small the change is, how surely the project wants it, its age, and earlier tries that were closed. The app asks GitHub again about the first few, so that none is already done. It is an estimate, because the maintainers decide.

## Opening a pull request

The page of a finished fix shows the pull request description: what was wrong, what changed and how it was tested. Under it are notes only for you, in simple words: how the change works and what a maintainer may ask. Read them before you approve, or use them to write your own text.

Approve a fix, check the title and description, and press "Open pull request". The app makes your copy of the project on GitHub, sends the fix there as one commit in your name, and opens the pull request. Nothing is sent before you press the button. If someone else has a pull request for the same issue, it says that yours would be a duplicate and sends it only if you insist. It refuses when the issue has been closed, when you already have an open pull request in that project, or when the description does not say that AI was used.

The Pull requests page lists what you have open, merged and closed in public projects, and puts the ones where a maintainer is waiting for you on top. The Usage page shows the tokens and the API price of each fix.

## Using another AI model

Settings, AI model: use your Claude login, or an [OpenRouter](https://openrouter.ai) key with any model that can use tools. Open source and free ones are marked. The key is encrypted with your password, sent only to OpenRouter, and never shown again. Claude Code still does the work with these models, but it is made for Claude, so they may finish fewer fixes. OpenRouter bills you for models that are not free.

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
| Ctrl + I | Ask Claude, on every page |

If you paste a link to your own fork, the app adds the original project, because that is where the issues are.

## Limits

- It does not post comments. Copy the question for the maintainers and paste it on the issue yourself.
- Fixes work for any project whose tests can run in a Linux container. Tried on real projects in Python, JavaScript and TypeScript, Go, Rust, Java, Ruby, PHP, C# and C. C++, Kotlin, Elixir, Dart, Swift, Perl, Haskell and Julia are allowed but not tried yet.
- Tests that need PostgreSQL, MySQL, MariaDB, Redis or MongoDB get their own empty database for each run. Other services do not work.
- Android, iPhone, Mac, Windows-only and Unity projects cannot be tested here. The app says so and writes no fix. When a project's setup fails, the reason is kept, so the next issue does not spend tokens on it again.
- It works on one fix per project at a time, and on three projects at the same time. Settings can change how many.
- The Claude, OpenRouter and pull request steps have been tested with stand-ins, not yet with real accounts.
- Tested on Linux. Mac and Windows have not been tried.

## Tests

    npm test
    npm run test:app
    npm run test:explorer
    npm run test:paste
    npm run test:fix
    npm run test:hint
    npm run test:continue
    npm run test:several
    npm run test:delete

The others open the real window and need the internet. The last five also need Docker, and write a fix from start to finish. `npm run test:sandbox` checks that project code really is contained.
