plan, architecture structure base on this repo: https://github.com/alan2207/bulletproof-react
Create a Checklist: The plan must contain a list of todo items that can be checked off as they are completed for each agent new todo list.
write the code base om this skill: vercel-react-best-practices(for Next js) also folw the roles docs/ai-dev-os.
use this skill for naming class, types, interfaces, functions, veribles softaworks/agent-toolkit@naming-analyzer
use .agents/skills/verify-procharting/SKILL.md to verify changes affecting app behavior.
coding rules: docs/guidelines.md it lists which files under docs/ai-dev-os are in force and which sections do not apply. Do not apply anything else from that submodule.
please remove all mannered prose.
Review Changes: Add a review section to the todo.md file with a summary of the changes made and any relevant information.
Do Not Be Lazy: NEVER BE LAZY. If there is a bug, find the root cause and fix it properly. Do not implement temporary fixes.
Simplicity in Fixes: Make all fixes and code changes as simple as humanly possible. They should only impact necessary code relevant to the task and nothing else to avoid introducing new bugs.
after you finnish ALWAYS test with camoufox or Playwright and devtools (if it's mobile app test with xcodebuildmcp )your changes.
always update ARCHITECTURE.md file (an index; put the detail in the matching docs/architecture/*.md file) when current architecture is changed or you find something new.
Only modify code directly related to the task. Don't refactor, reformat, or 'improve' unrelated code.
commit , push (check for conflicts),wait until merge it, clean
clean playwright images or what ever you use as you Finnish
ssh command: "sshpass -p "$SSH_PASSWORD" ssh -o StrictHostKeyChecking=no -i ~/.ssh/id_ed25519 procharts" details for the server in .env file
any changeon this file without my permission is prohibited.
For project verification, use the verify-procharting skill in .agents/skills/verify-procharting/SKILL.md and read its features/README.md before testing. Update the matching feature map when user-facing behavior changes.
