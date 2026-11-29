FROM ubuntu:24.04

RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y tmux bash procps curl openssh-client \
  && rm -rf /var/lib/apt/lists/* \
  && printf 'set -g status off\nset-hook -g session-created "set-option -g status off"\nset-hook -g client-attached "set-option -g status off"\n' >/root/.tmux.conf \
  && printf 'export PS1="\\[\\e[1;32m\\]\\u@\\h:\\w\\$\\[\\e[0m\\] "\n' >/root/.bashrc

CMD ["tail", "-f", "/dev/null"]
