# Changing this skill

This skill is a link into the software-factory repo: an edit here is an edit in that repo's main checkout, and a commit left there stops every later land from updating it. Never patch, edit or commit it; it is locked for you. A change you want, your own lesson too, goes as one signal, and a lead lands it through a pull request:

Write the text with `write_file` to a new file under `/tmp`, never as a heredoc: the lock reads the whole command, and quoted lines that name this skill or a shell write get it refused.

```
why: <what happened>
what: integrations/hermes/fleet/<file>, section <heading>
change: <the current lines, then the new ones>
via: hermes, its own proposal
```

```bash
FACTORY_TOKEN="$FACTORY_SIGNAL_TOKEN" factory signal file --from owner:hermes --repo software-factory --title "Fleet skill: <what changes>" --name "<thing or effect>" --text @/tmp/<that file>
```

Then say in one line that the change is filed, not made.

