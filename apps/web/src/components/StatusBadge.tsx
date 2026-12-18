import React from 'react';

export const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  return <span className={`badge badge-${status}`}>{status}</span>;
};
