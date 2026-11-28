# Example "desktop project" image. Contract with Tryout, for a desktop streamed with Selkies:
#  - a LinuxServer Selkies base image brings the desktop, the stream and the nginx that serves
#    it on port 3000 under the session's base path (SUBFOLDER, set by the agent)
#  - keep the base image's user and entrypoint: its s6 init starts as root with the few
#    capabilities the agent grants, then runs the desktop as an unprivileged user
# Dependabot keeps the base image's digest current.

# The tag says which distribution; the digest pins the build.
FROM lscr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:fd79232cd3b1ce0810ab84494fc0cc79e297981fd42101d74aab673f969574cb

# The application, with everything it needs: sessions have no network.
RUN apt-get update \
 && apt-get install -y --no-install-recommends mousepad \
 && rm -rf /var/lib/apt/lists/*

# What the desktop starts, and what its right-click menu offers.
COPY tryout/autostart /defaults/autostart
COPY tryout/menu.xml /defaults/menu.xml
