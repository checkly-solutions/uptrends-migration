/**
 * Synthetic NormalizedMonitor fixtures for the tool-test suite.
 *
 * Every field uses example.com domains, RFC-5737 IPs, or invented identifiers
 * so the fixtures never leak customer data. Each exported helper returns a
 * fresh object, so a test can mutate the result in-place without leaking into
 * sibling tests.
 */

import type { NormalizedMonitor, UptrendsMonitor } from '../../src/shared/types.ts';

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function base(guid: string, name: string, type: NormalizedMonitor['type']): NormalizedMonitor {
  return {
    guid,
    name,
    type,
    rawType: type,
    isActive: true,
    generateAlert: true,
    checkIntervalMinutes: 5,
    locations: ['us-east-1'],
    privateLocations: [],
    originalCheckpoints: [1],
    raw: {
      MonitorGuid: guid,
      Name: name,
      MonitorType: type,
      IsActive: true,
      GenerateAlert: true,
      CheckInterval: 5,
    } as UptrendsMonitor,
  };
}

export function httpBareGet(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp01', 'Bare GET homepage', 'Https');
  m.raw.Url = 'https://www.example.com/';
  return deepClone(m);
}

export function httpWithHeaders(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp02', 'API with Authorization header', 'HttpCustom');
  m.raw.Url = 'https://api.example.com/v1/health';
  m.raw.HttpMethod = 'GET';
  m.raw.RequestHeaders = [{ Name: 'Authorization', Value: 'Bearer {{TOKEN}}' }];
  return deepClone(m);
}

export function httpWithBody(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp03', 'POST ingest', 'HttpCustom');
  m.raw.Url = 'https://api.example.com/v1/ingest';
  m.raw.HttpMethod = 'POST';
  m.raw.RequestBody = '{"probe":1}';
  m.raw.RequestHeaders = [{ Name: 'Content-Type', Value: 'application/json' }];
  return deepClone(m);
}

export function httpWithBasicAuth(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp04', 'Basic-auth staging', 'Http');
  m.raw.Url = 'http://staging.example.com/';
  m.raw.UserName = 'staging';
  m.raw.Password = '{{STAGING_PWD}}';
  m.raw.AuthenticationType = 'Basic';
  return deepClone(m);
}

export function httpWithMatchPatterns(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp05', 'Content assertion', 'HttpCustom');
  m.raw.Url = 'https://status.example.com/';
  m.raw.MatchPatterns = ['All systems operational', 'status: ok'];
  return deepClone(m);
}

export function httpPrivate(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturehttp06', 'Private RFC-1918', 'Https');
  m.raw.Url = 'https://10.0.0.5/health';
  m.privateLocations = ['internal-dc1'];
  m.locations = [];
  m.raw.IpVersion = 'IpV4';
  return deepClone(m);
}

export function dnsA(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturedns01', 'A record probe', 'Dns');
  m.raw.DnsQuery = 'api.example.com';
  m.raw.DnsServer = '8.8.8.8';
  m.raw.DnsExpectedResult = '203.0.113.42';
  m.raw.DnsLookupType = 'A';
  return deepClone(m);
}

export function dnsUnknownRecordType(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturedns02', 'Bogus DNS type', 'Dns');
  m.raw.DnsQuery = 'example.com';
  m.raw.DnsLookupType = 'WHATEVER';
  return deepClone(m);
}

export function pingIpv4(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixtureping01', 'Edge ping', 'Ping');
  m.raw.NetworkAddress = 'edge.example.com';
  return deepClone(m);
}

export function pingIpv6(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixtureping02', 'IPv6 ping', 'Ping');
  m.raw.NetworkAddress = 'ipv6.example.com';
  m.raw.IpVersion = 'IpV6';
  return deepClone(m);
}

export function pingUrlFallback(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixtureping03', 'Url fallback ping', 'Ping');
  m.raw.Url = 'https://host.example.com/path';
  return deepClone(m);
}

export function soapWithoutContentType(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturesoap01', 'SOAP add', 'WebserviceHttps');
  m.raw.Url = 'https://api.example.com/calc.asmx';
  m.raw.RequestBody = '<soap:Envelope><soap:Body><Add/></soap:Body></soap:Envelope>';
  m.raw.MatchPatterns = ['<AddResult>'];
  return deepClone(m);
}

export function soapWithContentType(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturesoap02', 'SOAP 1.2', 'WebserviceHttp');
  m.raw.Url = 'http://10.0.0.5/service';
  m.raw.RequestHeaders = [
    { Name: 'Content-Type', Value: 'application/soap+xml; charset=utf-8' },
    { Name: 'SOAPAction', Value: 'GetStatus' },
  ];
  m.raw.RequestBody = '<Envelope/>';
  m.raw.UserName = 'soapuser';
  m.raw.Password = '{{SOAP_PWD}}';
  m.raw.AuthenticationType = 'Basic';
  m.privateLocations = ['internal-dc1'];
  m.locations = [];
  return deepClone(m);
}

export function multiStepApi(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturemsa01', 'Login then profile', 'MultiStepApi');
  m.raw.MsaSteps = [
    {
      StepName: 'Login',
      StepUrl: 'https://api.example.com/v1/login',
      StepRequestMethod: 'POST',
      StepRequestHeaders: [{ Name: 'Content-Type', Value: 'application/json' }],
      StepRequestBody: '{"user":"test","pass":"{{PWD}}"}',
      StepExpectedHttpStatusCode: 200,
    },
    {
      StepName: 'Get profile',
      StepUrl: 'https://api.example.com/v1/profile',
      StepRequestMethod: 'GET',
      StepRequestHeaders: [{ Name: 'Authorization', Value: 'Bearer {{token}}' }],
      StepExpectedHttpStatusCode: 200,
    },
  ] as unknown[];
  return deepClone(m);
}

export function transactionPlainText(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturetx001', 'Checkout funnel', 'Transaction');
  m.raw.Url = 'https://shop.example.com/';
  m.raw.TransactionStepValue = 'Step 1: navigate to https://shop.example.com/\nStep 2: click #checkout';
  return deepClone(m);
}

export function transactionJsonScript(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturetx002', 'Private intranet flow', 'Transaction');
  m.privateLocations = ['internal-dc1'];
  m.locations = [];
  m.raw.TransactionStepValue =
    '{"steps":[{"type":"navigate","url":"https://intranet.example.corp/dashboard"}]}';
  return deepClone(m);
}

export function realBrowser(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturerbc01', 'Pricing page browser', 'RealBrowserCheck');
  m.raw.Url = 'https://www.example.com/pricing';
  return deepClone(m);
}

export function fullPage(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturefpc01', 'Landing fullpage', 'FullPageCheck');
  m.raw.Url = 'https://www.example.com/';
  return deepClone(m);
}

export function certificate(): NormalizedMonitor {
  const m = base('00000000-0000-0000-0000-fixturessl01', 'Cert expiry probe', 'Certificate');
  m.raw.Url = 'https://www.example.com';
  m.raw.CertificateExpirationWarningDays = 30;
  return deepClone(m);
}
