// Addresses of the brokers and databases the service-backed tests talk to, read from the environment
// (`services.env` holds the values for the compose file next to this one). An unset variable leaves the entry
// undefined and the test file skips itself; a malformed one throws at import so a typo is loud, not a skip.
const env = process.env;

function hostPort(name: string): { host: string; port: number } | undefined {
  const value = env[name];
  if (!value) return undefined;
  const { hostname, port } = new URL(value);
  return { host: hostname, port: Number(port) };
}

export const services = {
  redis: hostPort('BUNNEST_TEST_REDIS_URL'),
  nats: env.BUNNEST_TEST_NATS_URL,
  mqtt: env.BUNNEST_TEST_MQTT_URL,
  rmq: env.BUNNEST_TEST_RMQ_URL,
  kafka: env.BUNNEST_TEST_KAFKA_BROKER,
  mongodb: env.BUNNEST_TEST_MONGODB_URL,
  mysql: hostPort('BUNNEST_TEST_MYSQL_URL'),
};

/** describe title with the skip reason appended when the service is not configured. */
export function title(name: string, envVar: string, configured: unknown): string {
  return configured
    ? name
    : `${name} (skipped: set ${envVar}; see CONTRIBUTING.md "Tests that need services")`;
}
