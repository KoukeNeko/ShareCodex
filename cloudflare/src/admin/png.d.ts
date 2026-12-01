// PNGs are imported as Data modules (wrangler.toml's rules): their bytes.
declare module '*.png' {
  const data: ArrayBuffer
  export default data
}
