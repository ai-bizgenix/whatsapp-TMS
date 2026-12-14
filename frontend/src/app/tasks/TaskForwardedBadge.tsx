import styles from './tasks.module.css';

export function TaskForwardedBadge({ visible }: { visible?: boolean }) {
  return visible === true ? <span className={styles.forwardedBadge}>FORWARDED</span> : null;
}
