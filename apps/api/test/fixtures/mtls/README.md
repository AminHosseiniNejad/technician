Test-only certificates for the gateway mTLS uplink test (apps/api/test/gatewayMtls.test.ts). Never use them elsewhere.
ca.pem: CA that signed server.pem (CN=localhost) and the client certificates gw-test / gw-other.
rogue.pem: CN=gw-test but signed by another CA (must be refused). The CA keys were deleted after signing.
