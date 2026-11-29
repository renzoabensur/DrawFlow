"""Start a single DrawFlow web and MCP service."""
import argparse
import os

import uvicorn

from .app import create_app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default=os.getenv('DRAWFLOW_HOST', '127.0.0.1'))
    parser.add_argument('--port', type=int, default=int(os.getenv('DRAWFLOW_PORT', '8766')))
    args = parser.parse_args()
    os.environ['DRAWFLOW_PORT'] = str(args.port)
    uvicorn.run(create_app(), host=args.host, port=args.port)


if __name__ == '__main__':
    main()
