FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

WORKDIR /opt/routed-harness/plugin
COPY plugin/package.json plugin/package-lock.json ./
RUN npm ci --include=dev --ignore-scripts && npm cache clean --force

COPY plugin/src ./src
COPY policy /opt/routed-harness/policy
COPY prices /opt/routed-harness/prices
ENV PATH="/opt/routed-harness/plugin/node_modules/.bin:${PATH}" \
    ROUTED_HOME="/opt/routed-harness" \
    ROUTED_TRACE_DIR="/home/node/.pi/agent/routed-traces" \
    PI_OFFLINE=1
USER node
WORKDIR /work
ENTRYPOINT ["pi"]
CMD ["--provider", "routed", "--model", "auto", "--extension", "/opt/routed-harness/plugin/src/index.ts"]
