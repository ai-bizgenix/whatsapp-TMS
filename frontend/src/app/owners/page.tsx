import { redirect } from 'next/navigation';

export default function OwnersPage() {
  redirect('/employees?role=admin');
}
