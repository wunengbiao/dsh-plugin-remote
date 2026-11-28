/** Open one forwarded channel on either backend (ssh2 client or OpenSSH child). */
export function openForwardChannel(client, { srcHost = '127.0.0.1', srcPort = 0, dstHost, dstPort }) {
  return new Promise((resolve, reject) => {
    try {
      client.forwardOut(srcHost, srcPort, dstHost, dstPort, (error, channel) => (error ? reject(error) : resolve(channel)))
    } catch (error) {
      reject(error)
    }
  })
}
