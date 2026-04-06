# tile-scheduler-viz

Interactive visualization of the CUTLASS SM90 tile scheduler mapping for
`get_work_idx_m_and_n`.

## Local development

```bash
npm install
npm run dev
```

## GitHub Pages deployment

This repo is configured to deploy automatically with GitHub Actions.

1. Push the repository to GitHub.
2. Keep your default branch as `main` or `master`, or update
   `.github/workflows/deploy-pages.yml` if you use a different branch.
3. In GitHub repo settings, open `Settings > Pages` and make sure the source is
   `GitHub Actions`.
4. Push a commit. The workflow will build the Vite app and publish `dist/`.

The Vite production build uses relative asset paths, so it works on GitHub Pages
project sites without hard-coding the repository name.
