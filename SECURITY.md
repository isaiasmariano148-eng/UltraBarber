# Security Policy — UltraBarber Oficial

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 7.x     | ✅ Yes    |
| < 7.0   | ❌ No     |

## Security Controls & Certifications
- **Transport & Web Hardening:** TLS 1.3 + `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`), strict `Content-Security-Policy` (`frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
- **Static & Supply-Chain Analysis:** Continuous GitHub **CodeQL SAST**, **OpenSSF Scorecard**, and **Dependabot** automated vulnerability monitoring.
- **Data Protection (LGPD):** Tenant isolation, HttpOnly/SameSite session cookies, master-PIN protected financial operations, and immutable SHA-256 commission receipts.

## Reporting a Vulnerability
Please report security vulnerabilities privately via **GitHub Security Advisories**:
https://github.com/isaiasmariano148-eng/UltraBarber/security/advisories/new

We acknowledge reports within **48 hours** and target resolution within **14 days**.
