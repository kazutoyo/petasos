# The headless host on Linux, for Android settings. See "Linux" in docs/rfcs/0001-headless-host.md.
FROM ubuntu:24.04 AS tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates clang-18 cmake curl git libc++-18-dev libc++abi-18-dev libicu-dev libjpeg-dev libssl-dev libwebp-dev \
    ninja-build patchelf openjdk-17-jdk-headless openssl perl python3 unzip xz-utils zlib1g-dev \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node:22.23.0-bookworm /usr/local /usr/local
# The C++ library of Android and iOS. Packages with native code are only written for that one.
ENV CXXFLAGS=-stdlib=libc++
ENV CC=clang-18 CXX=clang++-18 ANDROID_HOME=/opt/android LANG=C.UTF-8
# Google has no Android tools for Linux on arm64. The build only needs CMake, and that the rest seems to be there.
RUN cd $(mkdir -p $ANDROID_HOME && echo $ANDROID_HOME) \
  && mkdir -p cmake/3.30.5/bin ndk/28.2.13676358 cmdline-tools/latest/bin \
  && ln -s /usr/bin/cmake /usr/bin/ctest /usr/bin/ninja cmake/3.30.5/bin/ \
  && echo "Pkg.Revision = 28.2.13676358" > ndk/28.2.13676358/source.properties \
  && ln -s /bin/false cmdline-tools/latest/bin/sdkmanager
WORKDIR /petasos

FROM tools
# --build compiles the host, which takes several minutes. Without it a finished one is downloaded.
ARG SETUP=
COPY Dockerfile ./
COPY native native
COPY scripts scripts
COPY prebuilt prebuilt
COPY example example
COPY package.json host.json compat.json ./
COPY src/bundle.js src/host.mjs src/cli.mjs src/
COPY test/assets-app.js test/intl-app.js test/
RUN scripts/setup.sh $SETUP && rm -rf ~/.gradle /usr/local/share/.cache
COPY . .
RUN npm ci
