# Muxbird shell integration for bash (Git Bash and WSL), loaded with --rcfile instead of ~/.bashrc.
# It runs the user's own startup files first (they are never edited), then reports the current folder
# before each prompt as OSC 9;9 with the Windows path (the same form Windows Terminal uses).
if [ -z "$__muxbird_loaded" ]; then
  __muxbird_loaded=1
  if [ -n "$MUXBIRD_BASH_LOGIN" ]; then
    # Git Bash normally starts as a login shell
    [ -f /etc/profile ] && . /etc/profile
    if [ -f ~/.bash_profile ]; then . ~/.bash_profile
    elif [ -f ~/.bash_login ]; then . ~/.bash_login
    elif [ -f ~/.profile ]; then . ~/.profile
    fi
  elif [ -f ~/.bashrc ]; then
    . ~/.bashrc
  fi
  __muxbird_cwd() {
    local p=""
    if command -v cygpath >/dev/null 2>&1; then p=$(cygpath -w "$PWD")
    elif command -v wslpath >/dev/null 2>&1; then p=$(wslpath -w "$PWD" 2>/dev/null)
    fi
    [ -n "$p" ] && printf '\033]9;9;"%s"\033\\' "$p"
  }
  PROMPT_COMMAND="__muxbird_cwd${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
fi
