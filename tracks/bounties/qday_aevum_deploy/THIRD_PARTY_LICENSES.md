# Third-party notices

The deployment tools and invoice app have zero external npm dependencies. The bundle contains project source under the included MIT licenses.

- **Node.js runtime.** The app and the bundle tool use Node.js standard library modules. The separately supplied Node.js runtime includes its own license and bundled component notices. See the [Node.js license and notices](https://github.com/nodejs/node/blob/v22.x/LICENSE).
- **Container base.** The recipe uses the official `node:22-alpine` image. Its Node.js distribution and Alpine packages carry their own notices and license terms. See the [Node.js Docker image source](https://github.com/nodejs/docker-node) and [Alpine Linux packages](https://pkgs.alpinelinux.org/packages).
- **Browser wallet interface.** The bridge calls the [EIP-1193 provider API](https://eips.ethereum.org/EIPS/eip-1193) and [EIP-3085 chain registration](https://eips.ethereum.org/EIPS/eip-3085). The user supplies their wallet extension or provider under that software's own terms.
