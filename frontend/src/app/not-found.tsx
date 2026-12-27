import { publicAsset } from '../lib/assets';

export default function NotFound() {
  return <main className="workspace"><div className="panel not-found">
    <img src={publicAsset('icon.svg')} alt="" width={64} height={64} />
    <h1>Workspace not found</h1>
    <p>This page does not exist.</p>
    <a className="button primary" href={publicAsset('')}>Return to workspace</a>
  </div></main>;
}
