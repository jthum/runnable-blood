function bad() {
  const x = null
  return x.missing
}
bad()
