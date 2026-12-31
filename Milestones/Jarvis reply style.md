# Jarvis reply style skill

Edit skills/jarvis-reply-style/SKILL.md to add response preferences and example phrases. The API reads the file for each assistant request in the web app and Telegram. Save edits to apply them to subsequent replies after the updated API is running.

The file guides wording through the model. Exact wording is not guaranteed. Existing Bylaws and applicable safety and platform limits still apply.

Set JARVIS_REPLY_SKILL_FILE to use a different local file. Keep personal preferences local if they should not be published to GitHub.

Validation and API typecheck/build passed. Restart the API once to load this feature.

## Telegram editing

Send /style to view the current preferences. Send /style add followed by a rule to save it. Telegram edits are saved to .jarvis/reply-style.md, which is local and excluded from Git. Once that file exists, it takes precedence over the starter skill file. Edit the local file directly to revise or remove rules. Restart the API once to enable these commands.
