# Contributing to Papyrash

Thank you for helping. You do not need any permission to start. Changes reach `main` only through pull requests, and Ashik Rabbani, the owner, reviews and merges them.

## Before you start

Look through the [issues](https://github.com/ashik-e-rabbani/Papyrash/issues) and comment on the one you want to work on. For a new idea, open an issue first, so nobody spends time on something that may not fit.

## Make your change

1. Click **Fork** on GitHub to get your own copy of the repository.
2. Clone your fork and create a branch:

       git clone https://github.com/YOUR-NAME/Papyrash.git
       cd Papyrash
       git switch -c feature/13-split-view

3. Install and start the live preview. You need [Node.js](https://nodejs.org) 20.19 or newer.

       npm install
       npm run dev

4. Try your change in Chrome or Edge, then check that the app builds:

       npm run build

5. Undo the changes the build made in `dist`, then commit and push to your fork:

       git restore dist
       git clean -fd dist
       git add .
       git commit -m "Add split view (#13)"
       git push -u origin feature/13-split-view

6. Open a pull request to `main`. Write `Closes #13` in the description, say how you tested it, and add a screenshot if it changes how something looks.

## Please keep in mind

- **Leave `dist` out of your pull request.** The owner rebuilds it.
- One pull request for each issue.
- Name branches `feature/`, `fix/` or `docs/`, then the issue number and a short name, such as `fix/21-tab-order`.
- Papyrash saves people's real writing. Never overwrite or delete a file without asking the person first.
- Ask in the issue before adding a new package.

By contributing, you agree that your work is shared under the [MIT licence](LICENSE).
