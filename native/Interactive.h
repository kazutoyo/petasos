#pragma once

#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <poll.h>
#include <system_error>
#include <unistd.h>

namespace petasos {
// A nonblocking self-pipe lets the JS thread wait for both stdin and RN.
// Bytes coalesce: a full pipe already guarantees a wakeup.
class Interactive {
  int fds[2];

 public:
  Interactive() {
    if (pipe(fds) || fcntl(fds[1], F_SETFL, O_NONBLOCK) == -1)
      throw std::system_error(errno, std::generic_category());
    // Keep getline from reading ahead into the next frame behind poll's back.
    setvbuf(stdin, nullptr, _IONBF, 0);
  }

  void wake() {
    while (write(fds[1], "x", 1) < 0 && errno == EINTR) {}
  }

  template<class Flush>
  bool wait(Flush flush) {
    pollfd inputs[] = {{STDIN_FILENO, POLLIN, 0}, {fds[0], POLLIN, 0}};
    for (;;) {
      if (poll(inputs, 2, -1) < 0) {
        if (errno == EINTR) continue;
        throw std::system_error(errno, std::generic_category());
      }
      if (inputs[1].revents) {
        char bytes[1024];
        if (read(fds[0], bytes, sizeof(bytes)) > 0) flush();
      }
      if (inputs[0].revents) return true;
    }
  }
};

inline Interactive input;
} // namespace petasos
