import React from 'react';
import { Link } from 'react-router-dom';
import Card from '../components/Card';
import { isStaffPort } from '../staffPort';

// An address the app doesn't have - instead of a blank page.
export default function NotFound() {
  const home = isStaffPort() ? '/hr/inbox' : '/';
  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
      <Card style={{ maxWidth: 560, width: '100%', padding: 28 }}>
        <h1 className="page-title" style={{ margin: '0 0 12px', color: 'var(--color-primary-dark)', fontSize: 26 }}>Page not found</h1>
        <p style={{ margin: '0 0 16px', lineHeight: 1.55 }}>
          There is no page at this address. The link may be mistyped, or the page may have moved.
        </p>
        <Link to={home}>{isStaffPort() ? 'Go to your Inbox' : 'See the open jobs'}</Link>
      </Card>
    </div>
  );
}
